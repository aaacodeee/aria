"""A.R.I.A. — licenze Pro.

Una licenza è un testo come  ARIA-XXXXX-XXXXX-…  che contiene (nome, email, data, edizione) firmati con Ed25519.
A.R.I.A. contiene solo la chiave PUBBLICA: può verificare le licenze ma non crearle.
Le licenze si creano con lo strumento privato «genera_licenza.py», che usa la chiave privata del venditore.
Implementazione Ed25519 di riferimento (RFC 8032), solo libreria standard.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re

# Chiave pubblica del venditore (32 byte, esadecimale). Sostituita da «genera_licenza.py --nuove-chiavi».
PUBLIC_KEY_HEX = "d7a432481f363638af208ffda993abeb03068d90ca4b51ddbecf722fa55d09ee"

# ---------------------------------------------------------------- Ed25519 (RFC 8032, sezione 6)
_p = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493
_d = -121665 * pow(121666, _p - 2, _p) % _p
_I = pow(2, (_p - 1) // 4, _p)


def _sha512(b: bytes) -> bytes:
    return hashlib.sha512(b).digest()


def _add(P, Q):
    A, B = (P[1] - P[0]) * (Q[1] - Q[0]) % _p, (P[1] + P[0]) * (Q[1] + Q[0]) % _p
    C, D = 2 * P[3] * Q[3] * _d % _p, 2 * P[2] * Q[2] % _p
    E, F, G, H = B - A, D - C, D + C, B + A
    return (E * F % _p, G * H % _p, F * G % _p, E * H % _p)


def _mul(s: int, P):
    Q = (0, 1, 1, 0)
    while s > 0:
        if s & 1:
            Q = _add(Q, P)
        P = _add(P, P)
        s >>= 1
    return Q


def _equal(P, Q) -> bool:
    return (P[0] * Q[2] - Q[0] * P[2]) % _p == 0 and (P[1] * Q[2] - Q[1] * P[2]) % _p == 0


def _recover_x(y: int, sign: int):
    if y >= _p:
        return None
    x2 = (y * y - 1) * pow(_d * y * y + 1, _p - 2, _p)
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_p + 3) // 8, _p)
    if (x * x - x2) % _p != 0:
        x = x * _I % _p
    if (x * x - x2) % _p != 0:
        return None
    if (x & 1) != sign:
        x = _p - x
    return x


_gy = 4 * pow(5, _p - 2, _p) % _p
_gx = _recover_x(_gy, 0)
_G = (_gx, _gy, 1, _gx * _gy % _p)


def _compress(P) -> bytes:
    zinv = pow(P[2], _p - 2, _p)
    x, y = P[0] * zinv % _p, P[1] * zinv % _p
    return int.to_bytes(y | ((x & 1) << 255), 32, "little")


def _decompress(s: bytes):
    if len(s) != 32:
        return None
    y = int.from_bytes(s, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    return None if x is None else (x, y, 1, x * y % _p)


def _expand(secret: bytes):
    h = _sha512(secret)
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a, h[32:]


def public_from_secret(secret: bytes) -> bytes:
    a, _ = _expand(secret)
    return _compress(_mul(a, _G))


def sign(secret: bytes, msg: bytes) -> bytes:
    a, prefix = _expand(secret)
    A = _compress(_mul(a, _G))
    r = int.from_bytes(_sha512(prefix + msg), "little") % _L
    R = _compress(_mul(r, _G))
    h = int.from_bytes(_sha512(R + A + msg), "little") % _L
    return R + int.to_bytes((r + h * a) % _L, 32, "little")


def verify(public: bytes, msg: bytes, sig: bytes) -> bool:
    if len(public) != 32 or len(sig) != 64:
        return False
    A, R = _decompress(public), _decompress(sig[:32])
    if not A or not R:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _L:
        return False
    h = int.from_bytes(_sha512(sig[:32] + public + msg), "little") % _L
    return _equal(_mul(s, _G), _add(R, _mul(h, A)))


# ---------------------------------------------------------------- formato della licenza
def _b32(b: bytes) -> str:
    return base64.b32encode(b).decode().rstrip("=")


def _unb32(s: str) -> bytes:
    return base64.b32decode(s + "=" * (-len(s) % 8))


def make_license(secret: bytes, name: str, email: str, date: str, edition: str = "pro", lid: str = "") -> str:
    payload = json.dumps({"n": name, "m": email, "d": date, "e": edition, "i": lid}, separators=(",", ":"), ensure_ascii=False).encode()
    blob = _b32(len(payload).to_bytes(2, "big") + payload + sign(secret, payload))
    return "ARIA-" + "-".join(blob[i:i + 5] for i in range(0, len(blob), 5))


def read_license(key: str) -> dict | None:
    """Restituisce i dati della licenza se la firma è valida, altrimenti None."""
    if not key or "__ARIA" in PUBLIC_KEY_HEX:
        return None
    s = key.strip().upper()
    s = re.sub(r"[^A-Z2-7]", "", s[5:] if s.startswith("ARIA-") else s)
    try:
        raw = _unb32(s)
        n = int.from_bytes(raw[:2], "big")
        payload, sig = raw[2:2 + n], raw[2 + n:2 + n + 64]
        if not verify(bytes.fromhex(PUBLIC_KEY_HEX), payload, sig):
            return None
        data = json.loads(payload.decode())
        return data if isinstance(data, dict) and data.get("e") in ("pro",) else None
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError, IndexError):
        return None
