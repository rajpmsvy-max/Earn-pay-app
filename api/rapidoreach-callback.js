const crypto = require('crypto');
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

function md5(str) {
  return crypto.createHash('md5').update(String(str)).digest('hex');
}

module.exports = async (req, res) => {
  try {
    const q = { ...req.query, ...(req.body || {}) };
    const appKey = (process.env.RAPIDOREACH_APP_KEY || '').trim();
    const endUserId = String(q.endUserId || q.userId || '').split('-')[0].trim();
    const transactionId = String(q.transactionId || '').trim();
    const offerInvitationId = String(q.offerInvitationId || '').trim();
    const status = String(q.status || '').toUpperCase();
    const offerHash = String(q.offerHash || '').toLowerCase();
    const txnHash = String(q.txnHash || '').toLowerCase();
    const grossUsd = parseFloat(q.amt || q.currencyAmt || '0') || 0;

    if (!appKey || !endUserId || !transactionId) {
      return res.status(400).send('Missing parameters');
    }
    if (offerInvitationId && offerHash && md5(offerInvitationId + appKey) !== offerHash) {
      return res.status(403).send('Invalid offerHash');
    }
    if (txnHash && md5(transactionId + appKey) !== txnHash) {
      return res.status(403).send('Invalid txnHash');
    }
    if ((status !== 'C' && status !== 'P') || grossUsd <= 0) {
      return res.status(200).send('1');
    }

    const db = getDb();
    const cbRef = db.collection('rapidoreach_callbacks').doc(transactionId);
    const userRef = db.collection('users').doc(endUserId);
    const cfgRef = db.collection('app_config').doc('monetization');

    await db.runTransaction(async (tx) => {
      const existingCb = await tx.get(cbRef);
      if (existingCb.exists) return;

      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) return;

      const cfgSnap = await tx.get(cfgRef);
      const margin = cfgSnap.exists ? (cfgSnap.data().ownerProfitMarginPercent ?? 40) : 40;
      const ptsPerUsd = cfgSnap.exists ? (cfgSnap.data().pointsPerDollar ?? 100) : 100;

      const userCash = Math.round(grossUsd * ((100 - margin) / 100) * 100) / 100;
      const userPts = Math.round(userCash * ptsPerUsd);
      const now = Date.now();

      tx.set(cbRef, { userId: endUserId, transactionId, status, grossUsd, userCash, userPts, createdAt: now });
      tx.update(userRef, {
        cashBalance: FieldValue.increment(userCash),
        totalEarnings: FieldValue.increment(userCash),
        totalPoints: FieldValue.increment(userPts),
        updatedAt: FieldValue.serverTimestamp()
      });
      tx.set(db.collection('transactions').doc(`rr_${transactionId}`), {
        userId: endUserId,
        title: 'RapidoReach Survey Completed',
        subtitle: `Verified S2S • ${transactionId}`,
        category: 'EARNING',
        pointsChange: userPts,
        cashChange: userCash,
        status: 'COMPLETED',
        referenceId: `RR-${transactionId.slice(-6).toUpperCase()}`,
        timestamp: now
      });
      tx.set(db.collection('notifications').doc(`rr_n_${transactionId}`), {
        userId: endUserId,
        title: 'Survey Reward Credited!',
        message: `+$${userCash.toFixed(2)} (${userPts} pts) RapidoReach se aapke wallet mein add ho gaya.`,
        category: 'TASK',
        timestamp: now,
        isRead: false
      });
    });

    return res.status(200).send('1');
  } catch (err) {
    console.error(err);
    return res.status(500).send('Error');
  }
};
