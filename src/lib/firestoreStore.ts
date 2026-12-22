import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
} from './firebase.ts';
import {
  makeDeterministicId,
  normalizeTicker,
} from './portfolioMath.ts';
import {
  SAMPLE_ACCOUNTS,
  SAMPLE_FAVORITES,
  SAMPLE_HOLDINGS,
} from './sampleData.ts';
import type {
  AccountType,
  FavoriteTicker,
  HoldingLot,
  MarketQuote,
  PortfolioAccount,
  PortfolioAnalysis,
  PriceSnapshot,
} from '../types/portfolio.ts';

function toIso(val: unknown): string | undefined {
  if (!val) return undefined;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return undefined;
}

export async function ensureUserProfile(user: {
  uid: string;
  email: string | null;
  displayName: string | null;
}): Promise<{ sampleSeeded: boolean; lastAutoAnalysisMonth?: string }> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        sampleSeeded: Boolean(data.sampleSeeded),
        lastAutoAnalysisMonth:
          typeof data.lastAutoAnalysisMonth === 'string'
            ? data.lastAutoAnalysisMonth
            : undefined,
      };
    }
    await setDoc(ref, {
      uid: user.uid,
      email: (user.email || '').slice(0, 254),
      displayName: (user.displayName || 'Investor').slice(0, 120),
      baseCurrency: 'USD',
      analysisCadence: 'monthly',
      sampleSeeded: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { sampleSeeded: false };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadUserWorkspace(uid: string): Promise<{
  accounts: PortfolioAccount[];
  holdings: HoldingLot[];
  favorites: FavoriteTicker[];
  analyses: PortfolioAnalysis[];
  priceHistory: PriceSnapshot[];
}> {
  const [accounts, holdings, favorites, analyses, priceHistory] =
    await Promise.all([
      (async () => {
        const path = `users/${uid}/accounts`;
        try {
          const q = query(
            collection(db, 'users', uid, 'accounts'),
            where('ownerId', '==', uid),
            limit(50)
          );
          const snap = await getDocs(q);
          return snap.docs.map((d) => {
            const x = d.data();
            return {
              id: String(x.id ?? d.id),
              ownerId: String(x.ownerId),
              name: String(x.name),
              type: x.type as AccountType,
              institution: String(x.institution ?? ''),
              currency: 'USD' as const,
              notes: String(x.notes ?? ''),
              createdAt: toIso(x.createdAt),
              updatedAt: toIso(x.updatedAt),
            };
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      })(),
      (async () => {
        const path = `users/${uid}/holdings`;
        try {
          const q = query(
            collection(db, 'users', uid, 'holdings'),
            where('ownerId', '==', uid),
            limit(200)
          );
          const snap = await getDocs(q);
          return snap.docs.map((d) => {
            const x = d.data();
            return {
              id: String(x.id ?? d.id),
              ownerId: String(x.ownerId),
              accountId: String(x.accountId),
              ticker: String(x.ticker),
              companyName: String(x.companyName ?? x.ticker),
              quantity: Number(x.quantity),
              purchasePrice: Number(x.purchasePrice),
              purchaseDate: String(x.purchaseDate),
              fees: Number(x.fees ?? 0),
              notes: String(x.notes ?? ''),
              idempotencyKey: String(x.idempotencyKey ?? d.id),
              createdAt: toIso(x.createdAt),
              updatedAt: toIso(x.updatedAt),
            };
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      })(),
      (async () => {
        const path = `users/${uid}/favorites`;
        try {
          const q = query(
            collection(db, 'users', uid, 'favorites'),
            where('ownerId', '==', uid),
            limit(50)
          );
          const snap = await getDocs(q);
          return snap.docs.map((d) => {
            const x = d.data();
            return {
              ticker: String(x.ticker ?? d.id),
              ownerId: String(x.ownerId),
              companyName: String(x.companyName ?? x.ticker),
              sector: String(x.sector ?? 'Equity'),
              notes: String(x.notes ?? ''),
              addedAt: toIso(x.addedAt),
            };
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      })(),
      (async () => {
        const path = `users/${uid}/analyses`;
        try {
          const q = query(
            collection(db, 'users', uid, 'analyses'),
            where('ownerId', '==', uid),
            limit(25)
          );
          const snap = await getDocs(q);
          return snap.docs
            .map((d) => {
              const x = d.data();
              return {
                id: String(x.id ?? d.id),
                ownerId: String(x.ownerId),
                periodKey: String(x.periodKey),
                triggerType: x.triggerType as 'monthly' | 'on_demand',
                model: String(x.model),
                promptVersion: String(x.promptVersion),
                idempotencyKey: String(x.idempotencyKey),
                summary: String(x.summary),
                performanceNotes: String(x.performanceNotes),
                concentrationNotes: String(x.concentrationNotes),
                dataQualityNotes: String(x.dataQualityNotes),
                recommendations: Array.isArray(x.recommendations)
                  ? x.recommendations
                  : [],
                basisAndLimitations: String(x.basisAndLimitations),
                metricsSnapshot: x.metricsSnapshot ?? {
                  totalMarketValue: 0,
                  totalCostBasis: 0,
                  totalUnrealizedGainLoss: 0,
                  totalUnrealizedGainLossPct: 0,
                  positionCount: 0,
                  lotCount: 0,
                  hasMissingQuotes: false,
                  hasStaleQuotes: false,
                },
                toolsUsed: Array.isArray(x.toolsUsed) ? x.toolsUsed : [],
                createdAt: toIso(x.createdAt),
              };
            })
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      })(),
      (async () => {
        const path = `users/${uid}/priceHistory`;
        try {
          const q = query(
            collection(db, 'users', uid, 'priceHistory'),
            where('ownerId', '==', uid),
            limit(120)
          );
          const snap = await getDocs(q);
          return snap.docs
            .map((d) => {
              const x = d.data();
              return {
                id: String(x.id ?? d.id),
                ownerId: String(x.ownerId),
                ticker: String(x.ticker),
                price: Number(x.price),
                previousClose: Number(x.previousClose),
                changePercent: Number(x.changePercent),
                currency: String(x.currency ?? 'USD'),
                source: String(x.source ?? 'Yahoo Finance'),
                status: x.status as 'fresh' | 'stale' | 'unavailable',
                asOf: String(x.asOf ?? ''),
                recordedAt: toIso(x.recordedAt),
              };
            })
            .sort((a, b) => (b.recordedAt || '').localeCompare(a.recordedAt || ''));
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, path);
        }
      })(),
    ]);

  return { accounts, holdings, favorites, analyses, priceHistory };
}

export async function createOrUpdateAccount(
  uid: string,
  input: {
    id?: string;
    name: string;
    type: AccountType;
    institution: string;
    notes: string;
  }
): Promise<PortfolioAccount> {
  const id = (input.id || makeDeterministicId('acc', `${input.name}-${Date.now()}`)).slice(
    0,
    64
  );
  const path = `users/${uid}/accounts/${id}`;
  const ref = doc(db, 'users', uid, 'accounts', id);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        name: input.name.trim().slice(0, 80),
        type: input.type,
        institution: input.institution.trim().slice(0, 80),
        notes: input.notes.trim().slice(0, 300),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id,
        ownerId: uid,
        name: input.name.trim().slice(0, 80),
        type: input.type,
        institution: input.institution.trim().slice(0, 80),
        currency: 'USD',
        notes: input.notes.trim().slice(0, 300),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      id,
      ownerId: uid,
      name: input.name.trim().slice(0, 80),
      type: input.type,
      institution: input.institution.trim().slice(0, 80),
      currency: 'USD',
      notes: input.notes.trim().slice(0, 300),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeAccount(uid: string, accountId: string): Promise<void> {
  const path = `users/${uid}/accounts/${accountId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'accounts', accountId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertHoldingLot(
  uid: string,
  input: {
    id?: string;
    accountId: string;
    ticker: string;
    companyName: string;
    quantity: number;
    purchasePrice: number;
    purchaseDate: string;
    fees: number;
    notes: string;
    idempotencyKey?: string;
  }
): Promise<HoldingLot> {
  const ticker = normalizeTicker(input.ticker);
  const idempotencyKey = (
    input.idempotencyKey ||
    `${input.accountId}-${ticker}-${input.purchaseDate}-${input.quantity}-${input.purchasePrice}`
  ).slice(0, 128);
  const id = (input.id || makeDeterministicId('lot', idempotencyKey)).slice(0, 128);
  const path = `users/${uid}/holdings/${id}`;
  const ref = doc(db, 'users', uid, 'holdings', id);

  try {
    const existing = await getDoc(ref);
    const payload = {
      accountId: input.accountId.slice(0, 64),
      ticker,
      companyName: (input.companyName || ticker).trim().slice(0, 120),
      quantity: Number(input.quantity),
      purchasePrice: Number(input.purchasePrice),
      purchaseDate: input.purchaseDate.slice(0, 10),
      fees: Math.max(0, Number(input.fees || 0)),
      notes: (input.notes || '').trim().slice(0, 400),
      idempotencyKey,
      updatedAt: serverTimestamp(),
    };
    if (existing.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        id,
        ownerId: uid,
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
    return {
      id,
      ownerId: uid,
      accountId: payload.accountId,
      ticker: payload.ticker,
      companyName: payload.companyName,
      quantity: payload.quantity,
      purchasePrice: payload.purchasePrice,
      purchaseDate: payload.purchaseDate,
      fees: payload.fees,
      notes: payload.notes,
      idempotencyKey,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeHoldingLot(uid: string, holdingId: string): Promise<void> {
  const path = `users/${uid}/holdings/${holdingId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'holdings', holdingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertFavoriteTicker(
  uid: string,
  fav: { ticker: string; companyName: string; sector: string; notes: string }
): Promise<FavoriteTicker> {
  const ticker = normalizeTicker(fav.ticker);
  const path = `users/${uid}/favorites/${ticker}`;
  const ref = doc(db, 'users', uid, 'favorites', ticker);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        companyName: (fav.companyName || ticker).trim().slice(0, 120),
        sector: (fav.sector || 'Equity').trim().slice(0, 80),
        notes: (fav.notes || '').trim().slice(0, 300),
      });
    } else {
      await setDoc(ref, {
        ticker,
        ownerId: uid,
        companyName: (fav.companyName || ticker).trim().slice(0, 120),
        sector: (fav.sector || 'Equity').trim().slice(0, 80),
        notes: (fav.notes || '').trim().slice(0, 300),
        addedAt: serverTimestamp(),
      });
    }
    return {
      ticker,
      ownerId: uid,
      companyName: (fav.companyName || ticker).trim().slice(0, 120),
      sector: (fav.sector || 'Equity').trim().slice(0, 80),
      notes: (fav.notes || '').trim().slice(0, 300),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeFavoriteTicker(uid: string, ticker: string): Promise<void> {
  const t = normalizeTicker(ticker);
  const path = `users/${uid}/favorites/${t}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'favorites', t));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function savePriceSnapshots(
  uid: string,
  quotes: MarketQuote[]
): Promise<void> {
  const valid = quotes.filter(
    (q) => q.price !== null && q.status !== 'unavailable'
  );
  if (valid.length === 0) return;

  const hourBucket = new Date().toISOString().slice(0, 13).replace(/[^0-9]/g, '');
  const batch = writeBatch(db);
  for (const q of valid.slice(0, 20)) {
    const id = makeDeterministicId('px', `${q.ticker}-${hourBucket}`);
    const ref = doc(db, 'users', uid, 'priceHistory', id);
    batch.set(ref, {
      id,
      ownerId: uid,
      ticker: q.ticker,
      price: Number(q.price ?? 0),
      previousClose: Number(q.previousClose ?? 0),
      changePercent: Number(q.changePercent ?? 0),
      currency: (q.currency || 'USD').slice(0, 8),
      source: (q.source || 'Yahoo Finance').slice(0, 60),
      status: q.status,
      asOf: (q.asOf || '').slice(0, 40),
      recordedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/priceHistory`);
  }
}

export async function saveAnalysisRecord(
  uid: string,
  analysis: PortfolioAnalysis
): Promise<void> {
  const id = makeDeterministicId('an', analysis.idempotencyKey);
  const path = `users/${uid}/analyses/${id}`;
  const ref = doc(db, 'users', uid, 'analyses', id);
  const payload = {
    id,
    ownerId: uid,
    periodKey: analysis.periodKey.slice(0, 16),
    triggerType: analysis.triggerType,
    model: analysis.model.slice(0, 64),
    promptVersion: analysis.promptVersion.slice(0, 32),
    idempotencyKey: analysis.idempotencyKey.slice(0, 128),
    summary: analysis.summary.slice(0, 4000),
    performanceNotes: analysis.performanceNotes.slice(0, 3000),
    concentrationNotes: analysis.concentrationNotes.slice(0, 3000),
    dataQualityNotes: analysis.dataQualityNotes.slice(0, 2000),
    recommendations: analysis.recommendations.slice(0, 10),
    basisAndLimitations: analysis.basisAndLimitations.slice(0, 2500),
    metricsSnapshot: analysis.metricsSnapshot,
    toolsUsed: analysis.toolsUsed.slice(0, 10),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const msg = err instanceof Error ? err.message : String(err);
    // Append-only rule denies update if the exact idempotent analysis ID already exists
    if (code === 'permission-denied' || msg.includes('already exists')) {
      try {
        const existing = await getDoc(ref);
        if (existing.exists()) {
          return;
        }
      } catch {
        // Fall through to normal Firestore error handling
      }
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function seedSamplePortfolioForUser(uid: string): Promise<void> {
  const batch = writeBatch(db);
  for (const acc of SAMPLE_ACCOUNTS) {
    const ref = doc(db, 'users', uid, 'accounts', acc.id);
    batch.set(ref, {
      id: acc.id,
      ownerId: uid,
      name: acc.name,
      type: acc.type,
      institution: acc.institution,
      currency: 'USD',
      notes: acc.notes,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  for (const lot of SAMPLE_HOLDINGS) {
    const ref = doc(db, 'users', uid, 'holdings', lot.id);
    batch.set(ref, {
      id: lot.id,
      ownerId: uid,
      accountId: lot.accountId,
      ticker: lot.ticker,
      companyName: lot.companyName,
      quantity: lot.quantity,
      purchasePrice: lot.purchasePrice,
      purchaseDate: lot.purchaseDate,
      fees: lot.fees,
      notes: lot.notes,
      idempotencyKey: lot.idempotencyKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  for (const fav of SAMPLE_FAVORITES) {
    const ref = doc(db, 'users', uid, 'favorites', fav.ticker);
    batch.set(ref, {
      ticker: fav.ticker,
      ownerId: uid,
      companyName: fav.companyName,
      sector: fav.sector,
      notes: fav.notes,
      addedAt: serverTimestamp(),
    });
  }
  const userRef = doc(db, 'users', uid);
  batch.update(userRef, {
    sampleSeeded: true,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/seed`);
  }
}
