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

module.exports = async (req, res) => {
  try {
    const q = { ...(req.query || {}), ...(req.body || {}) };

    const userId = String(q.user_id || q.userid || q.uid || q.subid || '').trim();
    const conversionId = String(
      q.conversion_id || q.txid || q.transaction_id || q.trans_id || ''
    ).trim();
    const status = String(q.status || 'approved').trim().toLowerCase();
    const grossUsd = parseFloat(q.payout_amount || q.payout || q.amount || q.reward || '0') || 0;

    if (!userId || !conversionId) {
      return res.status(400).send('Missing user_id or conversion_id');
    }

    if (['rejected', 'declined', 'chargeback', 'reversed', 'failed'].includes(status)) {
      return res.status(200).send('OK');
    }

    if (grossUsd <= 0) {
      return res.status(400).send('Invalid payout amount');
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

    if (outcome === 'USER_NOT_FOUND') {
      return res.status(404).send('User not found');
    }

    return res.status(200).send('OK');
  } catch (err) {
    console.error(err);
    return res.status(500).send('Error');
  }
};
