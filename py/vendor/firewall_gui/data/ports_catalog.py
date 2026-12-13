"""Names for the ports that show up in blocked-connection logs.

Only for labelling: a port number alone ("445") means little to most people,
while "445 · SMB" says at once that something was probing for file shares.
"""

PORT_NAMES = {
    20: "FTP data", 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS",
    67: "DHCP", 68: "DHCP", 69: "TFTP", 80: "HTTP", 110: "POP3", 111: "RPC",
    123: "NTP", 135: "MS RPC", 137: "NetBIOS", 138: "NetBIOS", 139: "NetBIOS",
    143: "IMAP", 161: "SNMP", 389: "LDAP", 443: "HTTPS", 445: "SMB", 465: "SMTPS",
    546: "DHCPv6", 547: "DHCPv6", 548: "AFP", 587: "SMTP", 631: "IPP printing",
    853: "DNS over TLS", 993: "IMAPS", 995: "POP3S", 1080: "SOCKS", 1194: "OpenVPN",
    1433: "MS SQL", 1723: "PPTP", 1900: "SSDP / UPnP", 2049: "NFS", 3306: "MySQL",
    3389: "RDP", 3702: "WS-Discovery", 5060: "SIP", 5353: "mDNS", 5355: "LLMNR",
    5432: "PostgreSQL", 5900: "VNC", 6379: "Redis", 8080: "HTTP alt",
    8443: "HTTPS alt", 9090: "Cockpit", 27017: "MongoDB", 51820: "WireGuard",
}


def port_name(port):
    try:
        return PORT_NAMES.get(int(port))
    except (TypeError, ValueError):
        return None


def port_label(port):
    name = port_name(port)
    return f"{port} · {name}" if name else str(port)
