from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import jwt
from fastapi import Header, HTTPException
from jwt import PyJWKClient

JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
_jwk_client = PyJWKClient(JWKS_URL, cache_keys=True, lifespan=3600)


def _load_firebase_config() -> dict[str, str]:
    root = Path(__file__).resolve().parent.parent
    cfg_path = root / "firebase-applet-config.json"
    if cfg_path.exists():
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            return {
                "projectId": str(data.get("projectId", "")),
                "firestoreDatabaseId": str(data.get("firestoreDatabaseId", "(default)")),
            }
        except Exception:
            pass
    return {"projectId": "", "firestoreDatabaseId": "(default)"}


_FILE_CFG = _load_firebase_config()
FIREBASE_PROJECT_ID = os.environ.get("FIREBASE_PROJECT_ID") or _FILE_CFG["projectId"]
FIRESTORE_DATABASE_ID = (
    os.environ.get("FIRESTORE_DATABASE_ID") or _FILE_CFG["firestoreDatabaseId"] or "(default)"
)


@dataclass
class VerifiedAuthUser:
    uid: str
    email: str
    email_verified: bool
    name: Optional[str]
    id_token: str


def extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization or not isinstance(authorization, str):
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        return None
    return parts[1].strip()


def verify_firebase_id_token(token: str) -> VerifiedAuthUser:
    if not FIREBASE_PROJECT_ID:
        raise ValueError("FIREBASE_PROJECT_ID is not configured on the server.")
    signing_key = _jwk_client.get_signing_key_from_jwt(token)
    payload = jwt.decode(
        token,
        signing_key.key,
        algorithms=["RS256"],
        audience=FIREBASE_PROJECT_ID,
        issuer=f"https://securetoken.google.com/{FIREBASE_PROJECT_ID}",
    )
    uid = str(payload.get("sub") or "")
    email = str(payload.get("email") or "")
    email_verified = payload.get("email_verified") is True
    name = str(payload.get("name")) if payload.get("name") else None

    if not uid:
        raise ValueError("Token is missing a valid user subject (sub).")
    if not email_verified:
        raise ValueError("A verified email address is required to access portfolio data.")

    return VerifiedAuthUser(
        uid=uid,
        email=email,
        email_verified=email_verified,
        name=name,
        id_token=token,
    )


async def require_firebase_auth(
    authorization: Optional[str] = Header(default=None),
) -> VerifiedAuthUser:
    token = extract_bearer_token(authorization)
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Authentication required. Sign in with Google to receive a bearer token.",
        )
    try:
        return verify_firebase_id_token(token)
    except Exception as exc:
        raise HTTPException(status_code=401, detail=str(exc) or "Invalid or expired token.")
