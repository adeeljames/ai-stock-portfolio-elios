from __future__ import annotations

from typing import Any
from urllib.parse import quote

import httpx

from backend.auth import FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID, VerifiedAuthUser

BASE_DOC_ROOT = f"projects/{FIREBASE_PROJECT_ID}/databases/{FIRESTORE_DATABASE_ID}/documents"
BASE_URL = f"https://firestore.googleapis.com/v1/{BASE_DOC_ROOT}"


def _decode_value(val: dict[str, Any] | None) -> Any:
    if not val:
        return None
    if "stringValue" in val:
        return val["stringValue"]
    if "integerValue" in val:
        return int(val["integerValue"])
    if "doubleValue" in val:
        return float(val["doubleValue"])
    if "booleanValue" in val:
        return bool(val["booleanValue"])
    if "timestampValue" in val:
        return val["timestampValue"]
    if "nullValue" in val:
        return None
    if "arrayValue" in val:
        return [_decode_value(item) for item in val["arrayValue"].get("values", [])]
    if "mapValue" in val:
        return {k: _decode_value(v) for k, v in val["mapValue"].get("fields", {}).items()}
    return None


def _decode_doc(doc: dict[str, Any]) -> dict[str, Any]:
    out = {k: _decode_value(v) for k, v in doc.get("fields", {}).items()}
    if not out.get("id") and doc.get("name"):
        out["id"] = str(doc["name"]).split("/")[-1]
    return out


def _encode_value(val: Any) -> dict[str, Any]:
    if val is None:
        return {"nullValue": None}
    if isinstance(val, bool):
        return {"booleanValue": val}
    if isinstance(val, int):
        return {"integerValue": str(val)}
    if isinstance(val, float):
        return {"doubleValue": val}
    if isinstance(val, str):
        return {"stringValue": val}
    if isinstance(val, list):
        return {"arrayValue": {"values": [_encode_value(item) for item in val]}}
    if isinstance(val, dict):
        return {"mapValue": {"fields": {k: _encode_value(v) for k, v in val.items()}}}
    return {"stringValue": str(val)}


async def _run_owner_query(
    user: VerifiedAuthUser,
    collection_id: str,
    limit_count: int,
) -> list[dict[str, Any]]:
    url = f"{BASE_URL}/users/{quote(user.uid, safe='')}:runQuery"
    payload = {
        "structuredQuery": {
            "from": [{"collectionId": collection_id}],
            "where": {
                "fieldFilter": {
                    "field": {"fieldPath": "ownerId"},
                    "op": "EQUAL",
                    "value": {"stringValue": user.uid},
                }
            },
            "limit": limit_count,
        }
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(
            url,
            headers={
                "Authorization": f"Bearer {user.id_token}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
    if resp.status_code >= 400:
        raise RuntimeError(
            f"Firestore read failed ({resp.status_code}) for {collection_id}: {resp.text[:200]}"
        )
    rows = resp.json()
    return [_decode_doc(row["document"]) for row in rows if isinstance(row, dict) and row.get("document")]


async def rest_list_accounts(user: VerifiedAuthUser) -> list[dict[str, Any]]:
    docs = await _run_owner_query(user, "accounts", 50)
    return [
        {
            "id": str(d.get("id", "")),
            "ownerId": str(d.get("ownerId", user.uid)),
            "name": str(d.get("name", "")),
            "type": str(d.get("type", "other")),
            "institution": str(d.get("institution", "")),
            "currency": "USD",
            "notes": str(d.get("notes", "")),
            "createdAt": d.get("createdAt"),
            "updatedAt": d.get("updatedAt"),
        }
        for d in docs
    ]


async def rest_list_holdings(user: VerifiedAuthUser) -> list[dict[str, Any]]:
    docs = await _run_owner_query(user, "holdings", 200)
    return [
        {
            "id": str(d.get("id", "")),
            "ownerId": str(d.get("ownerId", user.uid)),
            "accountId": str(d.get("accountId", "")),
            "ticker": str(d.get("ticker", "")),
            "companyName": str(d.get("companyName") or d.get("ticker") or ""),
            "quantity": float(d.get("quantity", 0)),
            "purchasePrice": float(d.get("purchasePrice", 0)),
            "purchaseDate": str(d.get("purchaseDate", "")),
            "fees": float(d.get("fees", 0) or 0),
            "notes": str(d.get("notes", "")),
            "idempotencyKey": str(d.get("idempotencyKey") or d.get("id") or ""),
            "createdAt": d.get("createdAt"),
            "updatedAt": d.get("updatedAt"),
        }
        for d in docs
    ]


async def rest_get_latest_analysis(user: VerifiedAuthUser) -> dict[str, Any] | None:
    docs = await _run_owner_query(user, "analyses", 20)
    if not docs:
        return None
    docs.sort(key=lambda d: str(d.get("createdAt") or ""), reverse=True)
    return docs[0]


async def rest_upsert_holding(
    user: VerifiedAuthUser,
    holding: dict[str, Any],
) -> dict[str, str]:
    holding_id = str(holding["id"])
    doc_name = f"{BASE_DOC_ROOT}/users/{user.uid}/holdings/{holding_id}"
    headers = {"Authorization": f"Bearer {user.id_token}"}

    async with httpx.AsyncClient(timeout=10.0) as client:
        existing_resp = await client.get(f"https://firestore.googleapis.com/v1/{doc_name}", headers=headers)
        exists = existing_resp.status_code == 200

        fields: dict[str, Any] = {
            "accountId": _encode_value(holding["accountId"]),
            "ticker": _encode_value(holding["ticker"]),
            "companyName": _encode_value(holding["companyName"]),
            "quantity": _encode_value(holding["quantity"]),
            "purchasePrice": _encode_value(holding["purchasePrice"]),
            "purchaseDate": _encode_value(holding["purchaseDate"]),
            "fees": _encode_value(holding["fees"]),
            "notes": _encode_value(holding["notes"]),
            "idempotencyKey": _encode_value(holding["idempotencyKey"]),
        }

        if not exists:
            fields["id"] = _encode_value(holding_id)
            fields["ownerId"] = _encode_value(user.uid)

        transforms = (
            [{"fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME"}]
            if exists
            else [
                {"fieldPath": "createdAt", "setToServerValue": "REQUEST_TIME"},
                {"fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME"},
            ]
        )

        write_obj: dict[str, Any] = {
            "update": {"name": doc_name, "fields": fields},
            "updateTransforms": transforms,
        }
        if exists:
            write_obj["updateMask"] = {
                "fieldPaths": [
                    "accountId",
                    "ticker",
                    "companyName",
                    "quantity",
                    "purchasePrice",
                    "purchaseDate",
                    "fees",
                    "notes",
                    "idempotencyKey",
                ]
            }

        commit_resp = await client.post(
            f"{BASE_URL}:commit",
            headers={**headers, "Content-Type": "application/json"},
            json={"writes": [write_obj]},
        )

    if commit_resp.status_code >= 400:
        raise RuntimeError(
            f"Holding write rejected by security rules ({commit_resp.status_code}): {commit_resp.text[:240]}"
        )

    return {"action": "updated" if exists else "created", "holdingId": holding_id}
