import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  type VerifiedAuthUser,
} from './auth.ts';
import type {
  AccountType,
  HoldingLot,
  PortfolioAccount,
  PortfolioAnalysis,
} from '../types/portfolio.ts';

const BASE_DOC_ROOT = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
const BASE_URL = `https://firestore.googleapis.com/v1/${BASE_DOC_ROOT}`;

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

function decodeValue(val: FirestoreValue | undefined): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((item) => decodeValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = decodeValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeDoc(doc: FirestoreDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = decodeValue(v);
  }
  if (!out.id && doc.name) {
    const parts = doc.name.split('/');
    out.id = parts[parts.length - 1];
  }
  return out;
}

function encodeValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      fields[k] = encodeValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

async function runOwnerQuery(
  user: VerifiedAuthUser,
  collectionId: string,
  limitCount: number
): Promise<Array<Record<string, unknown>>> {
  const url = `${BASE_URL}/users/${encodeURIComponent(user.uid)}:runQuery`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${user.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'ownerId' },
            op: 'EQUAL',
            value: { stringValue: user.uid },
          },
        },
        limit: limitCount,
      },
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Firestore read failed (${resp.status}) for ${collectionId}: ${text.slice(0, 200)}`);
  }

  const rows = (await resp.json()) as Array<{ document?: FirestoreDocument }>;
  return rows
    .filter((r) => Boolean(r.document))
    .map((r) => decodeDoc(r.document as FirestoreDocument));
}

export async function restListAccounts(
  user: VerifiedAuthUser
): Promise<PortfolioAccount[]> {
  const docs = await runOwnerQuery(user, 'accounts', 50);
  return docs.map((d) => ({
    id: String(d.id ?? ''),
    ownerId: String(d.ownerId ?? user.uid),
    name: String(d.name ?? ''),
    type: (d.type as AccountType) || 'other',
    institution: String(d.institution ?? ''),
    currency: 'USD',
    notes: String(d.notes ?? ''),
    createdAt: typeof d.createdAt === 'string' ? d.createdAt : undefined,
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : undefined,
  }));
}

export async function restListHoldings(
  user: VerifiedAuthUser
): Promise<HoldingLot[]> {
  const docs = await runOwnerQuery(user, 'holdings', 200);
  return docs.map((d) => ({
    id: String(d.id ?? ''),
    ownerId: String(d.ownerId ?? user.uid),
    accountId: String(d.accountId ?? ''),
    ticker: String(d.ticker ?? ''),
    companyName: String(d.companyName ?? d.ticker ?? ''),
    quantity: Number(d.quantity ?? 0),
    purchasePrice: Number(d.purchasePrice ?? 0),
    purchaseDate: String(d.purchaseDate ?? ''),
    fees: Number(d.fees ?? 0),
    notes: String(d.notes ?? ''),
    idempotencyKey: String(d.idempotencyKey ?? d.id ?? ''),
    createdAt: typeof d.createdAt === 'string' ? d.createdAt : undefined,
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : undefined,
  }));
}

export async function restGetLatestAnalysis(
  user: VerifiedAuthUser
): Promise<PortfolioAnalysis | null> {
  const docs = await runOwnerQuery(user, 'analyses', 20);
  if (docs.length === 0) return null;
  const parsed = docs
    .map((d) => ({
      id: String(d.id ?? ''),
      ownerId: String(d.ownerId ?? user.uid),
      periodKey: String(d.periodKey ?? ''),
      triggerType: (d.triggerType as 'monthly' | 'on_demand') || 'on_demand',
      model: String(d.model ?? ''),
      promptVersion: String(d.promptVersion ?? ''),
      idempotencyKey: String(d.idempotencyKey ?? ''),
      summary: String(d.summary ?? ''),
      performanceNotes: String(d.performanceNotes ?? ''),
      concentrationNotes: String(d.concentrationNotes ?? ''),
      dataQualityNotes: String(d.dataQualityNotes ?? ''),
      recommendations: Array.isArray(d.recommendations)
        ? (d.recommendations as PortfolioAnalysis['recommendations'])
        : [],
      basisAndLimitations: String(d.basisAndLimitations ?? ''),
      metricsSnapshot: (d.metricsSnapshot as PortfolioAnalysis['metricsSnapshot']) ?? {
        totalMarketValue: 0,
        totalCostBasis: 0,
        totalUnrealizedGainLoss: 0,
        totalUnrealizedGainLossPct: 0,
        positionCount: 0,
        lotCount: 0,
        hasMissingQuotes: false,
        hasStaleQuotes: false,
      },
      toolsUsed: Array.isArray(d.toolsUsed) ? (d.toolsUsed as string[]) : [],
      createdAt: typeof d.createdAt === 'string' ? d.createdAt : undefined,
    }))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  return parsed[0] || null;
}

export async function restUpsertHolding(
  user: VerifiedAuthUser,
  holding: {
    id: string;
    accountId: string;
    ticker: string;
    companyName: string;
    quantity: number;
    purchasePrice: number;
    purchaseDate: string;
    fees: number;
    notes: string;
    idempotencyKey: string;
  }
): Promise<{ action: 'created' | 'updated'; holdingId: string }> {
  const docName = `${BASE_DOC_ROOT}/users/${user.uid}/holdings/${holding.id}`;
  const getResp = await fetch(`https://firestore.googleapis.com/v1/${docName}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${user.idToken}` },
  });

  const exists = getResp.ok;
  const fields: Record<string, FirestoreValue> = {
    accountId: encodeValue(holding.accountId),
    ticker: encodeValue(holding.ticker),
    companyName: encodeValue(holding.companyName),
    quantity: encodeValue(holding.quantity),
    purchasePrice: encodeValue(holding.purchasePrice),
    purchaseDate: encodeValue(holding.purchaseDate),
    fees: encodeValue(holding.fees),
    notes: encodeValue(holding.notes),
    idempotencyKey: encodeValue(holding.idempotencyKey),
  };

  if (!exists) {
    fields.id = encodeValue(holding.id);
    fields.ownerId = encodeValue(user.uid);
  }

  const fieldTransforms = exists
    ? [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
    : [
        { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ];

  const updateMaskPaths = exists
    ? [
        'accountId',
        'ticker',
        'companyName',
        'quantity',
        'purchasePrice',
        'purchaseDate',
        'fees',
        'notes',
        'idempotencyKey',
      ]
    : undefined;

  const commitResp = await fetch(`${BASE_URL}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${user.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docName, fields },
          ...(updateMaskPaths ? { updateMask: { fieldPaths: updateMaskPaths } } : {}),
          updateTransforms: fieldTransforms,
        },
      ],
    }),
  });

  if (!commitResp.ok) {
    const errText = await commitResp.text();
    throw new Error(
      `Holding write rejected by security rules or validation (${commitResp.status}): ${errText.slice(0, 240)}`
    );
  }

  return { action: exists ? 'updated' : 'created', holdingId: holding.id };
}
