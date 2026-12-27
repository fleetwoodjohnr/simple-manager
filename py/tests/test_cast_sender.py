"""The program that casts to a Google Cast device (packaging/gnome-extension/studio/cast_sender.py), against a stand-in for one."""
import datetime
import importlib.util
import os
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest

PROGRAM = os.path.join(os.path.dirname(os.path.abspath(__file__)), *['..'] * 2, 'packaging', 'gnome-extension', 'studio', 'cast_sender.py')
writes, sys.dont_write_bytecode = sys.dont_write_bytecode, True  # its folder is packaged as it is
spec = importlib.util.spec_from_file_location('cast_sender', PROGRAM)
sender = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sender)
sys.dont_write_bytecode = writes

try:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    import gi
    gi.require_version('Gst', '1.0')
    from gi.repository import Gst
    Gst.init(None)
    MISSING = [e for e in ('vp8enc', 'opusenc', 'clockoverlay', 'videoconvert') if not Gst.ElementFactory.find(e)]
except (ImportError, ValueError) as error:
    MISSING = [str(error)]


class Device:
    """Answers like a Google Cast device: control over TLS, picture and sound over UDP. Loses every 9th packet the first time."""

    def __init__(self, folder, codec=None, lose=9, silent=None, slow=0):
        self.codec, self.lose, self.silent, self.slow = codec, lose, silent, slow  # silent: from and to when it hears nothing
        self.said, self.streams, self.frames, self.delays, self.reports = [], {}, {}, [], {}
        self.lost = self.again = 0
        self.stopped = threading.Event()
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'device')])
        now = datetime.datetime.now(datetime.timezone.utc)
        cert = x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(1) \
            .not_valid_before(now).not_valid_after(now + datetime.timedelta(days=1)).sign(key, hashes.SHA256())
        file = os.path.join(folder, 'device.pem')
        with open(file, 'wb') as f:
            f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            f.write(cert.public_bytes(serialization.Encoding.PEM))
        self._context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self._context.load_cert_chain(file)
        self._listener = socket.create_server(('127.0.0.1', 0))
        self.port = self._listener.getsockname()[1]
        self._udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._udp.bind(('127.0.0.1', 0))
        self._udp.settimeout(0.1)
        threading.Thread(target=self._control, daemon=True).start()
        threading.Thread(target=self._media, daemon=True).start()

    def _control(self):
        connection = self._context.wrap_socket(self._listener.accept()[0], server_side=True)
        self.say = lambda source, space, body: connection.sendall(sender.pack('sender-0', space, body, source))
        read, running = b'', False
        while True:
            try:
                got = connection.recv(65536)
            except OSError:
                got = b''
            if not got:
                return
            read += got
            while len(read) >= 4 and len(read) >= 4 + int.from_bytes(read[:4], 'big'):
                size = 4 + int.from_bytes(read[:4], 'big')
                _source, space, body = sender.unpack(read[4:size])
                read = read[size:]
                self.said.append(body['type'])
                if body['type'] in ('GET_STATUS', 'LAUNCH', 'STOP'):
                    running = body['type'] == 'LAUNCH'
                    time.sleep(self.slow * running)
                    self.say('receiver-0', 'receiver', self.status(running))
                    if body['type'] == 'STOP':
                        self.stopped.set()
                elif body['type'] == 'OFFER':
                    offered = body['offer']['supportedStreams']
                    video = next(s for s in offered if s['type'] == 'video_source' and self.codec in (None, s['codecName']))
                    self.streams = {s['ssrc']: s for s in (offered[0], video)}
                    self.say('app', 'webrtc', {'type': 'ANSWER', 'seqNum': body['seqNum'], 'result': 'ok', 'answer': {
                        'udpPort': self._udp.getsockname()[1], 'sendIndexes': [s['index'] for s in self.streams.values()], 'ssrcs': [1, 2]}})

    @staticmethod
    def status(running):
        return {'type': 'RECEIVER_STATUS', 'status': {'applications': [{'appId': sender.MIRRORING, 'sessionId': 'one', 'transportId': 'app'}] if running else []}}

    def _media(self):
        parts, sizes, done, seen, began, told = {}, {}, {}, set(), None, 0
        while True:
            try:
                data, there = self._udp.recvfrom(2048)
            except TimeoutError:
                continue
            ssrc = int.from_bytes(data[4:8] if data[1] == 200 else data[8:12], 'big')
            if ssrc not in self.streams:
                continue
            if data[1] == 200:
                high, low, stamp = struct.unpack('>III', data[8:20])
                self.reports[ssrc] = (high - 2208988800 + low / (1 << 32), stamp)
                continue
            began = began or time.monotonic()
            if self.silent and self.silent[0] < time.monotonic() - began < self.silent[1]:
                self.lost += 1
                continue
            sequence, stamp, _ssrc, flags, frame, packet, last = struct.unpack('>HIIBBHH', data[2:18])
            if (ssrc, sequence) in seen:
                self.again += 1
            elif self.lose and sequence % self.lose == 0:
                seen.add((ssrc, sequence))
                self.lost += 1
                continue
            next_ = done.get(ssrc, -1) + 1
            newest = frame = sender.expand(frame, next_)
            if frame >= next_:
                parts.setdefault((ssrc, frame), {})[packet] = data[19 + 4 * (flags & 63):]
                sizes[ssrc, frame] = last + 1
            while len(whole := parts.get((ssrc, next_), {})) == sizes.get((ssrc, next_)):
                self._have(self.streams[ssrc], next_, b''.join(whole[n] for n in sorted(whole)), stamp if next_ == newest else None)
                del parts[ssrc, next_]
                done[ssrc] = next_
                next_ += 1
            if time.monotonic() - told > 0.02:
                told = time.monotonic()
                for s in self.streams:
                    missing = [(f & 255, n, 0) for (of, f), whole in parts.items() if of == s for n in range(sizes[s, f]) if n not in whole]
                    newest = max((f for of, f in parts if of == s), default=0)
                    missing += [(f & 255, 0xffff, 0) for f in range(done.get(s, -1) + 1, newest) if (s, f) not in parts]
                    self._udp.sendto(feedback(s, done.get(s, -1), *missing[:20]), there)

    def _have(self, stream, number, data, stamp):
        nonce = bytearray.fromhex(stream['aesIvMask'])
        for i, byte in enumerate(struct.pack('>I', number)):
            nonce[8 + i] ^= byte
        cipher = Cipher(algorithms.AES(bytes.fromhex(stream['aesKey'])), modes.CTR(bytes(nonce))).decryptor()
        self.frames.setdefault(stream['codecName'], []).append(cipher.update(data))
        if stamp is not None and stream['ssrc'] in self.reports and stream['type'] == 'video_source':
            at, then = self.reports[stream['ssrc']]
            self.delays.append(time.time() - at - ((stamp - then + (1 << 31) & 0xffffffff) - (1 << 31)) / 90000)


def feedback(ssrc, done, *missing):
    body = struct.pack('>II4sBBH', 1, ssrc, b'CAST', done & 255, len(missing), 400) + b''.join(struct.pack('>BHB', *m) for m in missing)
    return struct.pack('>BBH', 0x80 | 15, 206, len(body) // 4) + body


class Formats(unittest.TestCase):
    def test_messages(self):
        message = sender.pack('receiver-0', 'receiver', {'type': 'LAUNCH', 'name': 'é' * 200})
        self.assertEqual(int.from_bytes(message[:4], 'big'), len(message) - 4)
        self.assertEqual(sender.unpack(message[4:]), ('sender-0', 'receiver', {'type': 'LAUNCH', 'name': 'é' * 200}))
        for wrong in (message[4:40] + b'\xff', b'\x0b', b'\xff' * 12, b'\x32\x02{x', b'\x12\x01\xff'):
            with self.assertRaises(ValueError):
                sender.unpack(wrong)
        self.assertEqual(sender.unpack(b'\x32\x02[]'), ('', '', {}))

    def test_devices(self):
        text = [b'id=abc', b'fn=Living room', b'ca=4101', b'broken', b'\xff\xfe=1']
        self.assertEqual(sender.device('x', '192.0.2.5', 8009, text), {'id': 'abc', 'name': 'Living room', 'ip': '192.0.2.5', 'port': 8009})
        self.assertIsNone(sender.device('x', '192.0.2.5', 8009, [b'ca=4100']))  # a speaker
        self.assertIsNone(sender.device('x', '192.0.2.5', 8009, [b'ca=4133']))  # a group
        self.assertIsNone(sender.device('x', '192.0.2.5', 8009, []))

    def test_frame_numbers(self):
        self.assertEqual([sender.expand(255, -1), sender.expand(0, 255), sender.expand(250, 260), sender.expand(5, 250)], [-1, 256, 250, 261])

    @unittest.skipIf(any('cryptography' in m for m in MISSING), 'needs python3-cryptography')
    def test_feedback(self):
        track = sender.Track('video', 96, 7, 90000)
        for size in (sender.PAYLOAD * 3, 10, 0):
            packets = track.cut(bytes(size), 1, False)
            self.assertEqual(len(packets), max(1, -(-size // sender.PAYLOAD)))
            self.assertTrue(all(len(p) <= 1472 for p, _sent in packets))
        first = track.waiting[0]
        self.assertEqual(track.feedback(feedback(7, -1, (0, 0, 0b10), (0, 9, 0xff), (77, 0, 0))), ([first[0], first[2]], False))
        self.assertEqual(track.feedback(feedback(7, -1, (0, 0xffff, 0))), (first, False))
        self.assertEqual(track.feedback(feedback(8, 1)), ([], False))
        self.assertEqual(track.feedback(feedback(7, 9)), ([], False))  # more than was sent
        self.assertEqual((track.done, sorted(track.waiting)), (-1, [0, 1, 2]))
        self.assertEqual(track.feedback(feedback(7, 1) + struct.pack('>BBHII', 0x81, 206, 2, 1, 7)), ([], True))
        self.assertEqual((track.done, sorted(track.waiting)), (1, [2]))
        for broken in (b'', b'\x8f', feedback(7, 2)[:9], feedback(7, 2, (2, 0, 0))[:-3], b'\x8f\xce\xff\xff'):
            track.feedback(broken)


@unittest.skipIf(MISSING, f'needs {", ".join(MISSING)}')
class Casting(unittest.TestCase):
    def cast(self, seconds, **options):
        with tempfile.TemporaryDirectory() as folder, socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as systemd:
            systemd.bind(os.path.join(folder, 'notify'))
            systemd.settimeout(20)
            device = Device(folder, **options)
            process = subprocess.Popen([sys.executable, '-I', '-B', PROGRAM, 'test', '127.0.0.1', str(device.port)], stderr=subprocess.PIPE, text=True,
                                       env={**os.environ, 'NOTIFY_SOCKET': os.path.join(folder, 'notify')})
            try:
                self.assertEqual(systemd.recv(99), b'READY=1')
                yield device, process
                try:
                    process.wait(seconds)
                except subprocess.TimeoutExpired:
                    process.send_signal(signal.SIGTERM)
                process.wait(10)
                yield process.stderr.read()
            finally:
                process.kill()
                process.communicate()

    def check(self, codec, decode):
        run = self.cast(5, codec=codec)
        device, process = next(run)
        said = next(run)
        self.assertEqual((process.returncode, said), (0, ''))
        self.assertTrue(device.stopped.is_set())
        self.assertGreater(device.lost, 10)
        self.assertGreater(device.again, device.lost * 0.8)
        delays = sorted(device.delays)
        print(f'\n{codec}: {len(device.frames[codec])} pictures, {len(device.frames.get("opus", []))} pieces of sound, {device.lost} packets lost and '
              f'{device.again} sent again, from making to having a picture: {delays[len(delays) // 2] * 1000:.0f} ms, at worst {delays[-1] * 1000:.0f} ms', file=sys.stderr)
        self.assertGreater(len(device.frames[codec]), 60)
        self.assertLess(delays[len(delays) // 2], 0.3)
        if all(Gst.ElementFactory.find(e.split()[0]) for e in decode.split(' ! ')):
            pipeline = Gst.parse_launch(f'appsrc name=in ! {decode} ! fakesink name=out sync=false')
            source, shown = pipeline.get_by_name('in'), []
            pipeline.get_by_name('out').get_static_pad('sink').add_probe(Gst.PadProbeType.BUFFER, lambda *_: shown.append(1) or Gst.PadProbeReturn.OK)
            source.set_property('caps', Gst.Caps.from_string(f'video/x-{codec}' + (',stream-format=byte-stream,alignment=au' if codec == 'h264' else '')))
            pipeline.set_state(Gst.State.PLAYING)
            for data in device.frames[codec]:
                source.emit('push-buffer', Gst.Buffer.new_wrapped(data))
            source.emit('end-of-stream')
            end = pipeline.get_bus().timed_pop_filtered(20 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
            pipeline.set_state(Gst.State.NULL)
            self.assertEqual(end and end.type, Gst.MessageType.EOS)
            self.assertGreaterEqual(len(shown), len(device.frames[codec]) - 2)

    def test_vp8(self):
        self.check('vp8', 'vp8dec')

    @unittest.skipUnless(not MISSING and any(Gst.ElementFactory.find(e) for e in ('vah264enc', 'x264enc', 'openh264enc')), 'needs an H.264 encoder')
    def test_h264(self):
        self.check('h264', 'h264parse ! ' + ('avdec_h264' if Gst.ElementFactory.find('avdec_h264') else 'openh264dec'))

    def test_short_outage(self):
        run = self.cast(4.5, lose=0, silent=(1, 2.2))
        device, process = next(run)
        self.assertEqual((next(run), process.returncode), ('', 0))
        before = 1.2 * 30
        self.assertGreater(len(device.frames['h264' if 'h264' in device.frames else 'vp8']), before + 45)
        self.assertGreater(len(device.frames['opus']), 300)

    def test_stopped_there(self):
        run = self.cast(5, lose=0)
        device, process = next(run)
        device.say('receiver-0', 'receiver', device.status(False))
        self.assertIn('the cast was stopped there', next(run))
        self.assertEqual(process.returncode, 1)

    def test_cancelled_while_it_starts(self):
        with tempfile.TemporaryDirectory() as folder:
            device = Device(folder, slow=2)
            process = subprocess.Popen([sys.executable, '-I', '-B', PROGRAM, 'test', '127.0.0.1', str(device.port)])
            try:
                while 'LAUNCH' not in device.said:
                    time.sleep(0.05)
                process.terminate()
                self.assertEqual(process.wait(6), 0)
                self.assertTrue(device.stopped.is_set())
            finally:
                process.kill()
                process.wait()

    def test_goes_silent(self):
        run = self.cast(16, lose=0, silent=(1, 99))
        _device, process = next(run)
        self.assertIn('it no longer answers', next(run))
        self.assertEqual(process.returncode, 1)


if __name__ == '__main__':
    unittest.main()
