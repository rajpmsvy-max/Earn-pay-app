const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const DB_ID = 'ai-studio-android-earnpay-15140af9-7a64-4b8a-bf0e-42f5a75fca29';

function getDb() {
  if (!getApps().length) {
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    initializeApp({ credential: cert(sa) });
  }
  return getFirestore(getApps()[0], DB_ID);
}

function cleanVal(v) {
  const s = String(v ?? '').trim();
  if (!s || (s.startsWith('{') && s.endsWith('}'))) return '';
  return s;
}

function pickParam(sources, keys) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const k of keys) {
      const s = cleanVal(src[k]);
      if (s) return s;
    }
  }
  return '';
}

module.exports = async (req, res) => {
  try {
    let bodyObj = req.body || {};
    if (typeof bodyObj === 'string') {
      try { bodyObj = JSON.parse(bodyObj); } catch (_) { bodyObj = {}; }
    }
    const nested =
      (bodyObj && typeof bodyObj.data === 'object' && bodyObj.data) ||
      (bodyObj && typeof bodyObj.payload === 'object' && bodyObj.payload) ||
      {};
    const sources = [nested, bodyObj, req.query || {}];

    const userId = pickParam(sources, ['user_id', 'userid', 'uid', 'subid', 'player_id']);
    const conversionId = pickParam(sources, ['conversion_id', 'txid', 'transaction_id', 'trans_id', 'id']);
    const status = (pickParam(sources, ['status', 'state']) || 'approved').toLowerCase();
    const grossUsd = parseFloat(
      pickParam(sources, ['payout_amount', 'payout', 'amount', 'reward', 'usd_amount']) || '0'
    ) || 0;

    const isRejected = ['rejected', 'declined', 'chargeback', 'reversed', 'failed'].includes(status);
    const isTestPing =
      Boolean(bodyObj.test || bodyObj.is_test || (req.query && (req.query.test || req.query.is_test))) ||
      !userId ||
      !conversionId ||
      grossUsd <= 0 ||
      userId.toLowerCase().startsWith('test');

    // Test ping par bhi 200 OK bhejein (bina kisi ko free coin diye)
    if (isRejected || isTestPing) {
      return res.status(200).json({ ok: true, credited: false });
    }

    const db = getDb();
    const cbRef = db.collection('rewardtym_callbacks').doc(conversionId);
    const userRef = db.collection('users').doc(userId);
    const cfgRef = db.collection('app_config').doc('monetization');

    const outcome = await db.runTransaction(async (tx) => {
      const existingCb = await tx.get(cbRef);
      if (existingCb.exists) return 'DUPLICATE';

      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) return 'USER_NOT_FOUND';

      const cfgSnap = await tx.get(cfgRef);
      const margin = cfgSnap.exists ? (cfgSnap.data().ownerProfitMarginPercent ?? 40) : 40;
      const ptsPerUsd = cfgSnap.exists ? (cfgSnap.data().pointsPerDollar ?? 100) : 100;
      const clampedMargin = Math.min(95, Math.max(0, Number(margin)));
      const userCash = Math.round(grossUsd * ((100 - clampedMargin) / 100) * 100) / 100;
      const userPts = Math.round(userCash * Number(ptsPerUsd));
      const now = Date.now();

      tx.set(cbRef, { userId, conversionId, status, grossUsd, userCash, userPts, createdAt: now });
      tx.update(userRef, {
        cashBalance: FieldValue.increment(userCash),
        totalEarnings: FieldValue.increment(userCash),
        totalPoints: FieldValue.increment(userPts),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('transactions').doc(`rt_${conversionId}`), {
        userId,
        title: 'RewardTym Offer Completed',
        subtitle: `Verified S2S • ${conversionId}`,
        category: 'EARNING',
        pointsChange: userPts,
        cashChange: userCash,
        status: 'COMPLETED',
        referenceId: `RT-${conversionId.slice(-6).toUpperCase()}`,
        timestamp: now,
      });
      tx.set(db.collection('notifications').doc(`rt_n_${conversionId}`), {
        userId,
        title: 'Offer Reward Credited!',
        message: `+$${userCash.toFixed(2)} (${userPts} pts) RewardTym se aapke wallet mein add ho gaya.`,
        category: 'TASK',
        timestamp: now,
        isRead: false,
      });
      return 'CREDITED';
    });

    return res.status(200).json({ ok: true, credited: outcome === 'CREDITED', outcome });
  } catch (err) {
    console.error(err);
    return res.status(500).send('Error');
  }
};
