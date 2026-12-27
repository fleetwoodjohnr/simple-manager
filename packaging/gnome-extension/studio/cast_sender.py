#!/usr/bin/python3
"""Casts the screen to a Google Cast device (Chromecast, Google TV) the way browsers do: about half a second behind.

GNOME Network Displays sends such a device a film without an end, and its player stores seconds of it first. Here the
device runs its mirroring app, and gets each picture as it is made: H.264 or VP8, with Opus sound, encrypted, over UDP.
The formats are those of Chromium's Open Screen library (cast/streaming, BSD-3-Clause).

    cast_sender.py find            one line of JSON for each change: the devices on the home network
    cast_sender.py cast IP PORT    asks GNOME what to show and casts it until SIGTERM (cast.js runs it as a systemd unit:
                                   "active" is when the device has the first picture)
    cast_sender.py test IP PORT    the same with a test picture that has a clock, and a tick each second

ponytail: the device's identity isn't checked (GNOME Network Displays doesn't either): whoever can answer for its address
on the home network gets the picture. Checking needs Google's device certificates.
"""
import json
import os
import secrets
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time

MIRRORING = '0F5096E8'  # the app that every Google Cast device with a screen has for this
SPACE = 'urn:x-cast:com.google.cast.'
DELAY_MS = 400  # from the picture here to the picture there: Chromium's own choice, room for lost packets to come again
PAYLOAD = 1472 - 23  # what a packet carries: Ethernet's 1500 without the IP, UDP and longest Cast header
UNANSWERED = 15  # pictures on their way before new ones are left out
UNHEARD = 120  # the same for sound; frame numbers have 8 bits there, so it has to be less than 128
SILENCE = 10  # seconds without an answer until the device counts as gone
RATES = (800, 4000, 6000)  # kbit/s of picture: least, at first, most
SOUND = 'simple_manager_cast'  # cast.js looks for this output

# The first that is there wins, for each format. Hardware first: it leaves the processor alone.
ENCODERS = (
    ('h264', 'vah264enc', 'bitrate={k} rate-control=cbr b-frames=0 key-int-max=300 ! h264parse config-interval=-1', 1),
    ('h264', 'x264enc', 'bitrate={k} tune=zerolatency speed-preset=superfast key-int-max=300 vbv-buf-capacity=300 ! h264parse config-interval=-1', 1),
    ('h264', 'openh264enc', 'bitrate={b} rate-control=bitrate complexity=low gop-size=300 ! h264parse config-interval=-1', 1000),
    ('vp8', 'vp8enc', 'target-bitrate={b} end-usage=cbr deadline=1 cpu-used=8 threads=4 lag-in-frames=0 keyframe-max-dist=300 error-resilient=default', 1000),
)


class Failed(Exception):
    """Told to the journal."""


# -- the control channel: length, then a protobuf message with JSON in it, over TLS

def varint(n):
    out = b''
    while n > 127:
        out, n = out + bytes([n & 127 | 128]), n >> 7
    return out + bytes([n])


def pack(target, space, body, source='sender-0'):
    texts = ((2, source), (3, target), (4, SPACE + space), (6, json.dumps(body)))
    fields = {n: varint(n << 3 | 2) + varint(len(t.encode())) + t.encode() for n, t in texts}
    message = b'\x08\x00' + fields[2] + fields[3] + fields[4] + b'\x28\x00' + fields[6]
    return struct.pack('>I', len(message)) + message


def unpack(message):
    """(source, namespace, body) of a message; ValueError when it isn't one."""
    fields, at = {}, 0

    def number():
        nonlocal at
        value = shift = 0
        while shift < 64:
            byte = message[at]
            at += 1
            value |= (byte & 127) << shift
            if byte < 128:
                return value
            shift += 7
        raise ValueError('a number without an end')
    try:
        while at < len(message):
            tag = number()
            value = number()
            if tag & 7 == 2:
                fields[tag >> 3], at = message[at:at + value], at + value
            elif tag & 7:
                raise ValueError('an unknown field')
        body = json.loads(fields.get(6, b'{}'))
        return fields.get(2, b'').decode(), fields.get(4, b'').decode().removeprefix(SPACE), body if isinstance(body, dict) else {}
    except IndexError:
        raise ValueError('cut off') from None


class Channel:
    def __init__(self, ip, port):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
        self._socket = context.wrap_socket(socket.create_connection((ip, port), 5))
        self._socket.settimeout(0.5)
        self._read, self._pinged, self._before, self.app = b'', time.monotonic(), None, None

    def send(self, target, space, **body):
        self._socket.sendall(pack(target, space, body))

    def read(self):
        """The next message, or None after half a second without one."""
        if time.monotonic() - self._pinged > 5:
            self._pinged = time.monotonic()
            self.send('receiver-0', 'tp.heartbeat', type='PING')
        while True:
            size = int.from_bytes(self._read[:4], 'big')
            if size > 1 << 20:
                raise Failed('it sent something that is no answer')
            if len(self._read) >= 4 + size > 4:
                message, self._read = self._read[4:4 + size], self._read[4 + size:]
                try:
                    source, space, body = unpack(message)
                except ValueError:
                    continue
                if body.get('type') == 'PING':
                    self.send(source, 'tp.heartbeat', type='PONG')
                return source, space, body
            try:
                got = self._socket.recv(65536)
            except TimeoutError:
                return None
            if not got:
                raise Failed('it closed the connection')
            self._read += got

    def _wait(self, what, seconds, find):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            message = self.read()
            if message and (found := find(message[1], message[2])):
                return found
        raise Failed(f'no answer to: {what}')

    @staticmethod
    def _apps(body):
        apps = body.get('status', {}).get('applications') or []
        return {a['sessionId']: a for a in apps if a.get('appId') == MIRRORING and a.get('sessionId') and a.get('transportId')}

    def _started(self, _space, body):
        if body.get('type') == 'LAUNCH_ERROR':
            raise Failed(f'it won’t mirror: {body.get("reason")}')
        return next((a for s, a in self._apps(body).items() if s not in self._before), None)

    def launch(self, offer):
        """Starts the mirroring app and offers it the picture and sound; returns its answer."""
        self.send('receiver-0', 'tp.connection', type='CONNECT')
        self.send('receiver-0', 'receiver', type='GET_STATUS', requestId=1)
        self._before = self._wait('what runs there', 10, lambda _s, b: b.get('type') == 'RECEIVER_STATUS' and [self._apps(b)])[0]
        self.send('receiver-0', 'receiver', type='LAUNCH', appId=MIRRORING, requestId=2)
        self.app = self._wait('start mirroring', 40, self._started)  # some ask their owner first
        self.send(self.app['transportId'], 'tp.connection', type='CONNECT')
        self.send(self.app['transportId'], 'webrtc', **offer)
        answer = self._wait('the offer', 15, lambda _s, b: b.get('type') == 'ANSWER' and b)
        if answer.get('result') != 'ok':
            raise Failed(f'it refused the offer: {answer.get("error")}')
        return answer['answer']

    def follow(self):
        """Reads on; raises Failed when the mirroring app is gone."""
        source, _space, body = self.read() or (None, None, {})
        if body.get('type') == 'CLOSE' and source == self.app['transportId']:
            raise Failed('it ended the cast')
        if body.get('type') == 'RECEIVER_STATUS' and self.app['sessionId'] not in self._apps(body):
            raise Failed('the cast was stopped there')

    def stop(self):
        """Ends the mirroring app and waits for that: a new cast right away would be ended with it."""
        try:
            if self._before is not None and not self.app:  # cancelled while it was starting
                self.app = self._wait('start mirroring', 5, self._started)
            if self.app:
                self.send('receiver-0', 'receiver', type='STOP', sessionId=self.app['sessionId'], requestId=3)
                self._wait('stop', 3, lambda _s, b: b.get('type') == 'RECEIVER_STATUS' and self.app['sessionId'] not in self._apps(b))
            self._socket.close()
        except (OSError, Failed):
            pass  # it is gone already


# -- picture and sound

def expand(low, near):
    """The frame number with these last 8 bits that is nearest to another."""
    delta = (low - near) & 255
    return near + (delta - 256 if delta > 127 else delta)


class Track:
    """One stream: cuts frames into packets, and keeps them until the device has them."""

    def __init__(self, kind, payload_type, ssrc, rate):
        self.kind, self.payload_type, self.ssrc, self.rate = kind, payload_type, ssrc, rate
        self.key, self.mask = secrets.token_bytes(16), secrets.token_bytes(16)
        self.sequence, self.next, self.done = secrets.randbelow(1 << 16), 0, -1
        self.waiting = {}  # frame: [(packet, when it was last sent), …]
        self.packets = self.octets = 0

    def cut(self, data, timestamp, is_key):
        """The packets of the next frame."""
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        frame, self.next = self.next, self.next + 1
        nonce = bytearray(self.mask)
        for i, byte in enumerate(struct.pack('>I', frame & 0xffffffff)):
            nonce[8 + i] ^= byte
        data = Cipher(algorithms.AES(self.key), modes.CTR(bytes(nonce))).encryptor().update(data)
        last, packets = max(0, (len(data) - 1) // PAYLOAD), []
        for n in range(last + 1):
            tell = frame == 0 and n == 0  # the delay goes with the first packet
            packets.append(struct.pack('>BBHIIBBHHB', 0x80, self.payload_type | (0x80 if n == last else 0), self.sequence, timestamp & 0xffffffff,
                                       self.ssrc, (0x80 if is_key else 0) | 0x40 | tell, frame & 255, n, last, (frame if is_key else frame - 1) & 255) +
                           (struct.pack('>HH', 1 << 10 | 2, DELAY_MS) if tell else b'') + data[n * PAYLOAD:(n + 1) * PAYLOAD])
            self.sequence = self.sequence + 1 & 0xffff
        self.packets += len(packets)
        self.octets += sum(map(len, packets))
        self.waiting[frame] = [[p, 0.0] for p in packets]
        return self.waiting[frame]

    def report(self, now, running):
        """What time it is on this stream's own clock."""
        seconds = int(now)
        return struct.pack('>BBHIIIIII', 0x80, 200, 6, self.ssrc, seconds + 2208988800 & 0xffffffff, int((now - seconds) * (1 << 32)),
                           int(running * self.rate) & 0xffffffff, self.packets & 0xffffffff, self.octets & 0xffffffff)

    def feedback(self, data):
        """What the device says about this stream: (the packets that it misses, whether it needs a whole picture)."""
        missing, lost = [], False
        while len(data) >= 4 and data[0] >> 6 == 2:
            kind, size = data[1], 4 + 4 * int.from_bytes(data[2:4], 'big')
            subtype, body, data = data[0] & 31, data[4:size], data[size:]
            if kind != 206 or len(body) < 8 or int.from_bytes(body[4:8], 'big') != self.ssrc:
                continue
            lost |= subtype == 1
            if subtype != 15 or len(body) < 16 or body[8:12] != b'CAST':
                continue
            done = expand(body[12], self.done)
            if done >= self.next:
                continue  # it can't have what wasn't sent
            self.done = max(self.done, done)
            for frame in [f for f in self.waiting if f <= self.done]:
                del self.waiting[frame]
            for at in range(16, min(len(body) - 3, 16 + 4 * body[13]), 4):
                packets = self.waiting.get(expand(body[at], done + 1), [])
                first = int.from_bytes(body[at + 1:at + 3], 'big')
                wanted = range(len(packets)) if first == 0xffff else [first, *(first + 1 + i for i in range(8) if body[at + 3] >> i & 1)]
                missing += [packets[n] for n in wanted if n < len(packets)]
        return missing, lost


def offer(video, codecs, audio, size):
    def stream(track, index, codec, **more):
        return {'index': index, 'type': f'{track.kind}_source', 'codecName': codec, 'rtpProfile': 'cast', 'rtpPayloadType': track.payload_type,
                'ssrc': track.ssrc, 'targetDelay': DELAY_MS, 'aesKey': track.key.hex(), 'aesIvMask': track.mask.hex(),
                'timeBase': f'1/{track.rate}', 'receiverRtcpEventLog': False, **more}
    return {'type': 'OFFER', 'seqNum': 1, 'offer': {'castMode': 'mirroring', 'supportedStreams': [
        stream(audio, 0, 'opus', channels=2, bitRate=128000),
        *(stream(video, 1 + i, codec, channels=1, maxFrameRate='30/1', maxBitRate=RATES[2] * 1000, profile='', level='',
                 resolutions=[{'width': size[0], 'height': size[1]}]) for i, codec in enumerate(codecs))]}}


class Cast:
    def __init__(self, ip, port, picture, sound=None):
        self._ip, self._port, self._picture, self._sound = ip, port, picture, sound
        self._loop, self._why, self._over = GLib.MainLoop(), None, threading.Event()
        self._pipeline = self._channel = self._sink = None
        self._threads = []
        self._lock, self._answered, self._ready = threading.Lock(), 0.0, False
        self._rate, self._left_out, self._calm = RATES[1], 0, 0

    def end(self, why=None):
        if not self._over.is_set():
            self._why = why
            self._over.set()
            GLib.idle_add(self._loop.quit)

    def cancel(self, *_):
        """Ends the cast, also while the device is still being asked."""
        asking = not self._pipeline and not self._over.is_set()
        self.end()
        if asking:
            sys.exit(0)

    def run(self):
        """Casts until end(); raises Failed when that wasn't asked for."""
        self._video, self._audio = Track('video', 96, 50001 + secrets.randbelow(49999), 90000), Track('audio', 127, 1 + secrets.randbelow(49999), 48000)
        there = {}
        for codec, name, options, unit in ENCODERS:
            if codec not in there and Gst.ElementFactory.find(name):
                there[codec] = (name, options, unit)
        size = (1920, 1080) if (os.cpu_count() or 1) >= 4 or 'vah264enc' in str(there) else (1280, 720)
        try:
            self._channel = Channel(self._ip, self._port)
            answer = self._channel.launch(offer(self._video, there, self._audio, size))
            chosen = [i for i in answer['sendIndexes'] if 0 < i <= len(there)]
            if not chosen:
                raise Failed('it takes none of our formats')
            limit = ((answer.get('constraints') or {}).get('video') or {}).get('maxDimensions') or {}
            size = min(size, (int(limit.get('width') or 1920) & ~1, int(limit.get('height') or 1080) & ~1))
            self._udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self._udp.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1 << 20)
            self._udp.settimeout(0.05)
            self._there = (self._ip, int(answer['udpPort']))
            self._start(*list(there.items())[chosen[0] - 1], size, 0 in answer['sendIndexes'])
            self._threads = [threading.Thread(target=self._guard, args=[work], daemon=True) for work in (self._listen, self._follow)]
            for thread in self._threads:
                thread.start()
            if not self._over.is_set():
                self._loop.run()
        finally:
            self._over.set()
            for thread in self._threads:
                thread.join(2)  # two can't read the device's answers
            if self._pipeline:
                self._pipeline.set_state(Gst.State.NULL)
            if self._sink:
                self._sink.kill()
            if self._channel:
                self._channel.stop()
        if self._why:
            raise Failed(self._why)

    def _guard(self, work):
        try:
            while not self._over.is_set():
                work()
        except Exception as error:  # whatever it is, nobody would see a cast that stands still
            self.end(str(error) or type(error).__name__)

    def _output(self):
        """An output of its own for the sound that goes there; it goes when this program does. Else what plays here is sent."""
        try:
            self._sink = subprocess.Popen(['pw-cli'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
            self._sink.stdin.write(f'create-node adapter {{ factory.name=support.null-audio-sink node.name={SOUND} node.description="TV or projector" '
                                   'media.class=Audio/Sink audio.position=[FL FR] monitor.channel-volumes=true object.linger=false }\n')
            self._sink.stdin.flush()
            for _ in range(20):
                time.sleep(0.1)
                if SOUND in subprocess.run(['pw-cli', 'ls', 'Node'], capture_output=True, text=True, timeout=5).stdout:
                    return f'{SOUND}.monitor'
        except (OSError, subprocess.SubprocessError):
            pass
        return '@DEFAULT_MONITOR@'

    def _start(self, codec, encoder, size, sound):
        name, options, self._unit = encoder
        picture = (f'{self._picture} ! queue leaky=downstream max-size-buffers=2 max-size-bytes=0 max-size-time=0 ! videorate drop-only=true max-rate=30 '
                   '! identity name=gate silent=true ! videoconvert n-threads=2 ! videoscale n-threads=2 add-borders=true '
                   f'! video/x-raw,format={{(string)I420,(string)NV12}},width={size[0]},height={size[1]},pixel-aspect-ratio=1/1 '
                   f'! {name} name=encoder {options.format(k=self._rate, b=self._rate * 1000)} '
                   f'! video/x-{codec}{",stream-format=byte-stream,alignment=au" if codec == "h264" else ""} ! appsink name=video sync=false emit-signals=true')
        if sound and not self._sound:
            self._sound = f'pulsesrc device={self._output()} provide-clock=false buffer-time=60000 latency-time=10000'
        self._pipeline = Gst.parse_launch(picture + (f' {self._sound} ! audioconvert ! audioresample ! audio/x-raw,rate=48000,channels=2 ! queue '
                                                     '! opusenc bitrate=128000 frame-size=10 ! appsink name=audio sync=false emit-signals=true' if sound else ''))
        for track in (self._video, self._audio):
            if sink := self._pipeline.get_by_name(track.kind):
                sink.connect('new-sample', self._send, track)
        self._pipeline.get_by_name('gate').get_static_pad('src').add_probe(Gst.PadProbeType.BUFFER, self._gate)
        bus = self._pipeline.get_bus()
        bus.add_signal_watch()
        bus.connect('message::error', lambda _b, m: self.end(m.parse_error()[0].message))
        bus.connect('message::eos', lambda *_: self.end('the picture ended'))
        self._answered = time.monotonic()
        self._pipeline.use_clock(Gst.SystemClock.obtain())  # the screen's own stands still when the screen does
        self._pipeline.set_state(Gst.State.PLAYING)
        GLib.timeout_add_seconds(1, self._adapt)

    def _gate(self, _pad, _info):
        """Leaves pictures out before they are compressed while too many are on their way: none after them depends on them then."""
        if self._video.next - 1 - self._video.done < UNANSWERED:
            return Gst.PadProbeReturn.OK
        self._left_out += 1
        return Gst.PadProbeReturn.DROP

    def _adapt(self):
        """A picture that the network carries: smaller at once, larger slowly."""
        least, _first, most = RATES
        rate = self._rate
        self._calm = 0 if self._left_out else self._calm + 1
        if self._left_out:
            rate = max(least, rate * 7 // 10)
        elif self._calm >= 5:
            rate, self._calm = min(most, rate * 23 // 20), 0
        self._left_out = 0
        if rate != self._rate:
            self._rate = rate
            encoder = self._pipeline.get_by_name('encoder')
            encoder.set_property('target-bitrate' if encoder.find_property('target-bitrate') else 'bitrate', rate * self._unit)
        return not self._over.is_set()

    def _send(self, sink, track):
        sample = sink.emit('pull-sample')
        if track.next - 1 - track.done >= UNHEARD:
            return Gst.FlowReturn.OK
        buffer = sample.get_buffer()
        running = sample.get_segment().to_running_time(Gst.Format.TIME, buffer.pts)  # x264's own times start 1000 hours late
        with self._lock:
            packets = track.cut(buffer.extract_dup(0, buffer.get_size()), running * track.rate // Gst.SECOND, not buffer.has_flags(Gst.BufferFlags.DELTA_UNIT))
        self._post(packets)
        return Gst.FlowReturn.OK

    def _post(self, packets):
        for n, packet in enumerate(packets):
            if n and n % 20 == 0:
                time.sleep(0.002)  # a whole picture at once is more than many routers keep
            packet[1] = time.monotonic()
            try:
                self._udp.sendto(packet[0], self._there)
            except OSError:
                pass  # the device asks for what it misses

    def _listen(self):
        """Hears what the device has and misses, and tells it the time twice a second."""
        now = time.monotonic()
        if now - getattr(self, '_told', 0) > 0.5 and (clock := self._pipeline.get_clock()):
            self._told = now
            running = (clock.get_time() - self._pipeline.get_base_time()) / Gst.SECOND
            for track in (self._video, self._audio):
                if track.next:
                    self._udp.sendto(track.report(time.time(), running), self._there)
        for track in (self._video, self._audio):
            with self._lock:
                newest = track.waiting[max(track.waiting)][-1:] if track.waiting else []
            if newest and now - newest[0][1] > 0.2:
                self._post(newest)  # if all of it was lost, the device doesn't know that there is something to ask for
        if self._video.next - 1 == self._video.done:
            self._answered = now  # nothing is owed
        if now - self._answered > SILENCE:
            raise Failed('it no longer answers')
        try:
            data, (ip, _port) = self._udp.recvfrom(2048)
        except TimeoutError:
            return
        if ip != self._ip:
            return
        for track in (self._video, self._audio):
            before = track.done
            with self._lock:
                missing, lost = track.feedback(data)
            if track.done > before and track is self._video:
                self._answered = now
                if not self._ready:
                    self._ready = True
                    tell('READY=1')
            self._post([p for p in missing if now - p[1] > 0.04])  # it asks again before the first answer can be there
            if lost and track is self._video and now - getattr(self, '_whole', 0) > 0.3:
                self._whole = now
                self._pipeline.get_by_name('video').send_event(Gst.Event.new_custom(
                    Gst.EventType.CUSTOM_UPSTREAM, Gst.Structure.new_from_string('GstForceKeyUnit,all-headers=(boolean)true')))

    def _follow(self):
        self._channel.follow()


def tell(state):
    """Tells systemd (sd_notify)."""
    if address := os.environ.get('NOTIFY_SOCKET'):
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as s:
            s.sendto(state.encode(), '\0' + address[1:] if address[0] == '@' else address)


# -- GNOME asks what to show

PORTAL, DESKTOP, SCREENS = 'org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.ScreenCast'


def choose(bus, closed):
    """The picture that was chosen, as a GStreamer source; None when nothing was. `closed` is called when GNOME's own sign ends the sharing."""
    def request(method, signature, *values, **options):
        token, loop, answer = f'simple_manager_{secrets.token_hex(8)}', GLib.MainLoop(), []
        path = f'{DESKTOP}/request/{bus.get_unique_name()[1:].replace(".", "_")}/{token}'

        def got(*signal_):
            answer.extend(signal_[5].unpack())
            loop.quit()
        heard = bus.signal_subscribe(PORTAL, 'org.freedesktop.portal.Request', 'Response', path, None, Gio.DBusSignalFlags.NONE, got)
        bus.call_sync(PORTAL, DESKTOP, SCREENS, method, GLib.Variant(signature, (*values, {**options, 'handle_token': GLib.Variant('s', token)})), None, 0, -1, None)
        loop.run()
        bus.signal_unsubscribe(heard)
        return answer[1] if answer[0] == 0 else None

    def can(name):
        return bus.call_sync(PORTAL, DESKTOP, 'org.freedesktop.DBus.Properties', 'Get', GLib.Variant('(ss)', (SCREENS, name)), None, 0, -1, None).unpack()[0]
    session = request('CreateSession', '(a{sv})', session_handle_token=GLib.Variant('s', f'simple_manager_{secrets.token_hex(8)}'))
    if not session:
        raise Failed('GNOME doesn’t share the screen here')
    session = session['session_handle']
    bus.signal_subscribe(PORTAL, 'org.freedesktop.portal.Session', 'Closed', session, None, Gio.DBusSignalFlags.NONE, lambda *_: closed())
    if request('SelectSources', '(oa{sv})', session, types=GLib.Variant('u', can('AvailableSourceTypes') & 7),
               cursor_mode=GLib.Variant('u', 2 if can('AvailableCursorModes') & 2 else 1)) is None:
        return None
    chosen = request('Start', '(osa{sv})', session, '')
    if not chosen or not chosen.get('streams'):
        return None
    _answer, fds = bus.call_with_unix_fd_list_sync(PORTAL, DESKTOP, SCREENS, 'OpenPipeWireRemote', GLib.Variant('(oa{sv})', (session, {})), None, 0, -1, None, None)
    # A still screen is sent again now and then, so that the device doesn't count us as gone. PipeWire connects only what says that it wants video,
    # and makes up a shape for the pixels when none is named.
    return f'pipewiresrc fd={fds.get(0)} path={chosen["streams"][0][0]} do-timestamp=true keepalive-time=500 resend-last=true ! video/x-raw,pixel-aspect-ratio=1/1'


# -- the devices

def device(name, address, port, text):
    """A device as Avahi describes it; None for one without a screen, and for a group of speakers."""
    facts = dict(t.split('=', 1) for t in (bytes(t).decode(errors='replace') for t in text) if '=' in t)
    can = int(facts.get('ca', '0')) if facts.get('ca', '0').isdigit() else 0
    return {'id': facts.get('id') or name, 'name': facts.get('fn') or name, 'ip': address, 'port': port} if can & 1 and not can & 32 else None


def find():
    """Tells the devices on the home network, again with every change."""
    bus, avahi, loop = Gio.bus_get_sync(Gio.BusType.SYSTEM), 'org.freedesktop.Avahi', GLib.MainLoop()
    found = {}

    def told():
        print(json.dumps(list({d['id']: d for d in found.values() if d}.values())), flush=True)

    def resolved(_bus, result, key):
        try:
            answer = bus.call_finish(result).unpack()
        except GLib.Error:
            return  # it is gone again
        found[key] = device(answer[2], answer[7], answer[8], answer[9])
        told()

    def heard(_bus, _sender, _path, _iface, signal_, values):
        if signal_ in ('ItemNew', 'ItemRemove'):
            interface, protocol, name, kind, domain, _flags = values.unpack()
            key = (interface, name)
            if signal_ == 'ItemRemove':
                found.pop(key, None)
                told()
            else:
                bus.call(avahi, '/', f'{avahi}.Server', 'ResolveService', GLib.Variant('(iisssiu)', (interface, protocol, name, kind, domain, 0, 0)),
                         None, 0, 10000, None, resolved, key)
    # Before the question: the first answers come at once.
    bus.signal_subscribe(avahi, f'{avahi}.ServiceBrowser', None, None, None, Gio.DBusSignalFlags.NONE, heard)
    bus.call_sync(avahi, '/', f'{avahi}.Server', 'ServiceBrowserNew', GLib.Variant('(iissu)', (-1, 0, '_googlecast._tcp', '', 0)), None, 0, 10000, None)
    told()  # this works here, even when there are none
    loop.run()


def main(what='', ip='', port='0'):
    global Gio, GLib, Gst
    import cryptography  # noqa: F401 - tell now what is missing
    import gi
    gi.require_version('Gst', '1.0')
    from gi.repository import Gio, GLib, Gst
    Gst.init(None)
    if what == 'find':
        return find()
    if what not in ('cast', 'test'):
        sys.exit(__doc__)
    cast, bus = None, Gio.bus_get_sync(Gio.BusType.SESSION)  # kept to the end: GNOME stops sharing when the connection goes

    def stop(*_):
        if not cast:
            os._exit(0)  # while GNOME still asks
        cast.cancel()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        if what == 'test':
            cast = Cast(ip, int(port), 'videotestsrc is-live=true pattern=ball ! video/x-raw,width=1920,height=1080,framerate=30/1 ! clockoverlay '
                        'time-format=%H:%M:%S font-desc="Sans 90" halignment=center valignment=center', 'audiotestsrc is-live=true wave=ticks')
        elif picture := choose(bus, stop):
            cast = Cast(ip, int(port), picture)
        if cast:
            cast.run()
    except (Failed, OSError, GLib.Error) as why:
        sys.exit(f'The cast ended: {why}')
    return None


if __name__ == '__main__':
    main(*sys.argv[1:])
