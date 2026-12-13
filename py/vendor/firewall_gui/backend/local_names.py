"""Apply trusted-network mDNS settings and verify the live resolver state."""


class LocalNamesController:
    def __init__(self, netmgr, hardening):
        self._nm = netmgr
        self._hardening = hardening

    def apply(self, uuid, enabled, callback):
        """callback(ok, error); leave partial changes visible for a later retry."""
        desired = 1 if enabled else 0

        def changed_profile(ok, error):
            if not ok:
                callback(False, error)
                return

            def saved(mode, read_error):
                if read_error or mode != desired:
                    callback(False, read_error or f"profile still reports mDNS mode {mode}")
                    return
                self._nm.get_active_connections(active)

            self._nm.get_connection_mdns(uuid, saved)

        def active(connections, error):
            if error:
                callback(False, f"Saved to profile, but active interfaces could not be checked: {error}")
                return
            interfaces = sorted({c["device"] for c in connections or [] if c["uuid"] == uuid and c["device"]})
            if not interfaces:
                after_live()
                return
            remaining = {"count": len(interfaces), "errors": []}

            def checked(interface, mode, error):
                if error or mode != ("resolve" if enabled else "no"):
                    detail = str(error) if error else f"active mDNS mode is {mode or 'unknown'}"
                    remaining["errors"].append(f"{interface}: {detail}")
                remaining["count"] -= 1
                if remaining["count"]:
                    return
                if remaining["errors"]:
                    callback(False, "Saved to profile, but " + "; ".join(remaining["errors"]))
                else:
                    after_live()

            for interface in interfaces:
                def reapplied(ok, error, iface=interface):
                    if not ok:
                        checked(iface, None, error)
                    else:
                        self._nm.get_link_mdns(
                            iface, lambda mode, read_error: checked(iface, mode, read_error)
                        )

                self._nm.reapply_device(interface, reapplied)

        def after_live():
            if enabled:
                callback(True, None)
            else:
                def remaining_checked(any_enabled, error):
                    if error:
                        callback(False, error)
                    elif any_enabled:
                        callback(True, None)
                    else:
                        def gate_closed(ok, gate_error):
                            if not ok:
                                callback(False, gate_error)
                            else:
                                self._verify_gate(False, callback)

                        self._hardening.set_local_names(False, gate_closed)

                self._any_enabled(remaining_checked)

        if enabled:
            def gate_status(status, error):
                if error:
                    callback(False, error)
                    return
                was_enabled = bool((status or {}).get("state", {}).get("dns", {}).get("local_names"))

                def gate_set(ok, gate_error):
                    if not ok:
                        callback(False, gate_error)
                        return

                    self._verify_gate(True, gate_verified)

                def gate_verified(ok, gate_error):
                    if not ok:
                        callback(False, gate_error)
                        return

                    def profile_set(profile_ok, profile_error):
                        if profile_ok:
                            changed_profile(True, None)
                        elif was_enabled:
                            callback(False, profile_error)
                        else:
                            self._hardening.set_local_names(
                                False, lambda _ok, _err: callback(False, profile_error or _err)
                            )

                    self._nm.set_connection_mdns(uuid, desired, profile_set)

                self._hardening.set_local_names(True, gate_set)

            self._hardening.get_status(gate_status)
        else:
            self._nm.set_connection_mdns(uuid, desired, changed_profile)

    def _verify_gate(self, enabled, callback):
        def checked(status, error):
            if error:
                callback(False, error)
                return
            dns = (status or {}).get("state", {}).get("dns", {})
            resolver = (status or {}).get("dns_dropin") or {}
            network_manager = (status or {}).get("nm_mdns_dropin") or {}
            if bool(dns.get("local_names")) != enabled:
                callback(False, "helper still reports the previous local-name setting")
            elif enabled and (resolver.get("MulticastDNS") != "resolve" or
                              network_manager.get("connection.mdns") != "0"):
                callback(False, "resolver and NetworkManager mDNS defaults did not match")
            elif not enabled and network_manager:
                callback(False, "NetworkManager still has the local-name default")
            else:
                callback(True, None)

        self._hardening.get_status(checked)

    def _any_enabled(self, callback):
        def connections_loaded(connections, error):
            if error:
                callback(None, error)
                return
            uuids = {c["uuid"] for c in connections or [] if c["type"] != "loopback"}
            if not uuids:
                callback(False, None)
                return
            state = {"remaining": len(uuids), "enabled": False, "errors": []}

            def checked(mode, read_error):
                if read_error:
                    state["errors"].append(str(read_error))
                elif mode in (1, 2):
                    state["enabled"] = True
                state["remaining"] -= 1
                if state["remaining"]:
                    return
                if state["errors"]:
                    callback(None, "; ".join(state["errors"]))
                else:
                    callback(state["enabled"], None)

            for other_uuid in uuids:
                self._nm.get_connection_mdns(other_uuid, checked)

        self._nm.list_connections(connections_loaded)
