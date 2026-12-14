"""Zero-dependency Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) for Jord PWA.

Works natively with iOS 16.4+ Add-to-Home-Screen PWAs (web.push.apple.com),
Chrome/Android FCM, and Firefox Autopush using only `cryptography` + `httpx`
from Hermes's existing Python runtime.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import struct
import time
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

logger = logging.getLogger("jord.push")

DEFAULT_VAPID_PATH = Path.home() / ".hermes" / "jord_push_vapid.json"
DEFAULT_SUBS_PATH = Path.home() / ".hermes" / "jord_push_subs.json"
DEFAULT_VAPID_SUBJECT = os.environ.get("JORD_VAPID_SUBJECT", "mailto:admin@example.invalid")


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(data: str) -> bytes:
    s = data.strip()
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def encrypt_aes128gcm(payload: bytes, p256dh_b64u: str, auth_b64u: str) -> bytes:
    """Encrypt a Web Push payload per RFC 8291 (`aes128gcm`)."""
    ua_pub_bytes = _b64u_decode(p256dh_b64u)
    auth_secret = _b64u_decode(auth_b64u)
    if len(ua_pub_bytes) != 65 or ua_pub_bytes[0] != 0x04:
        raise ValueError("Invalid subscriber p256dh public key")
    if len(auth_secret) < 16:
        raise ValueError("Invalid subscriber auth secret")

    ua_pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub_bytes)
    as_priv = ec.generate_private_key(ec.SECP256R1())
    as_pub_bytes = as_priv.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )

    shared_secret = as_priv.exchange(ec.ECDH(), ua_pub)
    salt = os.urandom(16)

    key_info = b"WebPush: info\x00" + ua_pub_bytes + as_pub_bytes
    ikm = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=auth_secret,
        info=key_info,
    ).derive(shared_secret)

    cek = HKDF(
        algorithm=hashes.SHA256(),
        length=16,
        salt=salt,
        info=b"Content-Encoding: aes128gcm\x00",
    ).derive(ikm)

    nonce = HKDF(
        algorithm=hashes.SHA256(),
        length=12,
        salt=salt,
        info=b"Content-Encoding: nonce\x00",
    ).derive(ikm)

    # RFC 8188 final record delimiter 0x02
    ciphertext = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    record_size = 4096
    header = salt + struct.pack("!IB", record_size, len(as_pub_bytes)) + as_pub_bytes
    return header + ciphertext


def build_vapid_header(
    endpoint: str,
    private_key: ec.EllipticCurvePrivateKey,
    public_key_b64u: str,
    subject: str = DEFAULT_VAPID_SUBJECT,
    ttl_seconds: int = 12 * 3600,
) -> str:
    """Create RFC 8292 `Authorization: vapid t=..., k=...` header."""
    parsed = urlparse(endpoint)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError(f"Invalid push endpoint: {endpoint}")
    aud = f"{parsed.scheme}://{parsed.netloc}"

    header_b64 = _b64u_encode(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    claims_b64 = _b64u_encode(
        json.dumps(
            {"aud": aud, "exp": int(time.time()) + ttl_seconds, "sub": subject},
            separators=(",", ":"),
        ).encode()
    )
    signing_input = f"{header_b64}.{claims_b64}".encode("ascii")
    der_sig = private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der_sig)
    raw_sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    jwt_token = f"{header_b64}.{claims_b64}.{_b64u_encode(raw_sig)}"
    return f"vapid t={jwt_token}, k={public_key_b64u}"


class WebPushManager:
    """Manages persistent VAPID keys, browser subscriptions, and async push delivery."""

    def __init__(
        self,
        vapid_path: Path = DEFAULT_VAPID_PATH,
        subs_path: Path = DEFAULT_SUBS_PATH,
        subject: str = DEFAULT_VAPID_SUBJECT,
    ) -> None:
        self.vapid_path = Path(vapid_path)
        self.subs_path = Path(subs_path)
        self.subject = subject
        self._private_key: Optional[ec.EllipticCurvePrivateKey] = None
        self._public_key_b64u: str = ""
        self._ensure_vapid()

    def _ensure_vapid(self) -> None:
        self.vapid_path.parent.mkdir(parents=True, exist_ok=True)
        if self.vapid_path.exists():
            try:
                data = json.loads(self.vapid_path.read_text(encoding="utf-8"))
                pem = data["privatePem"].encode("utf-8")
                priv = serialization.load_pem_private_key(pem, password=None)
                if isinstance(priv, ec.EllipticCurvePrivateKey):
                    pub_bytes = priv.public_key().public_bytes(
                        encoding=serialization.Encoding.X962,
                        format=serialization.PublicFormat.UncompressedPoint,
                    )
                    self._private_key = priv
                    self._public_key_b64u = _b64u_encode(pub_bytes)
                    return
            except Exception as exc:
                logger.warning("Failed loading VAPID keys (%s); regenerating", exc)

        priv = ec.generate_private_key(ec.SECP256R1())
        pem = priv.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        ).decode("utf-8")
        pub_bytes = priv.public_key().public_bytes(
            encoding=serialization.Encoding.X962,
            format=serialization.PublicFormat.UncompressedPoint,
        )
        pub_b64u = _b64u_encode(pub_bytes)
        payload = {
            "publicKey": pub_b64u,
            "privatePem": pem,
            "subject": self.subject,
            "createdAt": time.time(),
        }
        tmp = self.vapid_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.vapid_path)
        self._private_key = priv
        self._public_key_b64u = pub_b64u
        logger.info("Generated persistent VAPID push keypair (%s)", self.vapid_path)

    @property
    def public_key(self) -> str:
        return self._public_key_b64u

    def _load_subs(self) -> List[Dict[str, Any]]:
        if not self.subs_path.exists():
            return []
        try:
            data = json.loads(self.subs_path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save_subs(self, subs: List[Dict[str, Any]]) -> None:
        self.subs_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.subs_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(subs, indent=2), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.subs_path)

    def list_subscriptions(self) -> List[Dict[str, Any]]:
        return self._load_subs()

    def subscribe(self, subscription: Dict[str, Any], label: str = "") -> Dict[str, Any]:
        endpoint = str(subscription.get("endpoint") or "").strip()
        keys = subscription.get("keys") or {}
        p256dh = str(keys.get("p256dh") or "").strip()
        auth = str(keys.get("auth") or "").strip()
        if not endpoint or not p256dh or not auth:
            raise ValueError("Subscription requires endpoint, keys.p256dh, and keys.auth")
        # Validate keys up-front
        _ = _b64u_decode(p256dh)
        _ = _b64u_decode(auth)

        subs = self._load_subs()
        now = time.time()
        record = {
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh, "auth": auth},
            "label": (label or "").strip()[:80],
            "updatedAt": now,
        }
        replaced = False
        for idx, existing in enumerate(subs):
            if existing.get("endpoint") == endpoint:
                record["createdAt"] = existing.get("createdAt", now)
                subs[idx] = record
                replaced = True
                break
        if not replaced:
            record["createdAt"] = now
            subs.append(record)
        self._save_subs(subs)
        return record

    def unsubscribe(self, endpoint: str) -> bool:
        ep = endpoint.strip()
        subs = self._load_subs()
        kept = [s for s in subs if s.get("endpoint") != ep]
        if len(kept) == len(subs):
            return False
        self._save_subs(kept)
        return True

    async def send_notification(
        self,
        *,
        title: str,
        body: str,
        session_id: Optional[str] = None,
        tag: Optional[str] = None,
        urgency: str = "high",
        attention_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Broadcast a push notification to all registered devices; prunes 404/410 dead endpoints."""
        subs = self._load_subs()
        if not subs or self._private_key is None:
            return {"sent": 0, "failed": 0, "pruned": 0, "total": len(subs)}

        payload_obj: Dict[str, Any] = {
            "title": (title or "Jord").strip()[:120],
            "body": (body or "").strip()[:320],
            "tag": tag or (f"jord-{session_id}" if session_id else "jord-general"),
            "timestamp": int(time.time() * 1000),
        }
        if session_id:
            payload_obj["sessionId"] = session_id
            payload_obj["url"] = f"/?chat={session_id}"
        if attention_id:
            payload_obj["attentionId"] = attention_id
            payload_obj["url"] = f"/?attention={attention_id}"
        payload_bytes = json.dumps(payload_obj, ensure_ascii=False).encode("utf-8")

        sent = 0
        failed = 0
        dead_endpoints: List[str] = []

        async with httpx.AsyncClient(timeout=12.0, http2=False) as client:
            async def _deliver(sub: Dict[str, Any]) -> None:
                nonlocal sent, failed
                ep = str(sub.get("endpoint") or "")
                keys = sub.get("keys") or {}
                try:
                    encrypted = encrypt_aes128gcm(
                        payload_bytes,
                        str(keys.get("p256dh") or ""),
                        str(keys.get("auth") or ""),
                    )
                    auth_hdr = build_vapid_header(
                        ep,
                        self._private_key,  # type: ignore[arg-type]
                        self._public_key_b64u,
                        subject=self.subject,
                    )
                    resp = await client.post(
                        ep,
                        content=encrypted,
                        headers={
                            "Authorization": auth_hdr,
                            "Content-Encoding": "aes128gcm",
                            "Content-Type": "application/octet-stream",
                            "TTL": "86400",
                            "Urgency": urgency,
                        },
                    )
                    if 200 <= resp.status_code < 300:
                        sent += 1
                    elif resp.status_code in (404, 410):
                        dead_endpoints.append(ep)
                        failed += 1
                        logger.info("Pruning expired Web Push subscription (%s): %s", resp.status_code, ep[:60])
                    else:
                        failed += 1
                        logger.warning("Web Push delivery failed (%s) to %s: %s", resp.status_code, ep[:60], resp.text[:200])
                except Exception as exc:
                    failed += 1
                    logger.warning("Web Push error for %s: %s", ep[:60], exc)

            await asyncio.gather(*(_deliver(s) for s in subs))

        if dead_endpoints:
            dead_set = set(dead_endpoints)
            kept = [s for s in self._load_subs() if s.get("endpoint") not in dead_set]
            self._save_subs(kept)

        return {
            "sent": sent,
            "failed": failed,
            "pruned": len(dead_endpoints),
            "total": len(subs),
        }
