const crypto = require('crypto');

module.exports = (req, res) => {
  const uid = String(req.query.uid || '').trim();
  const appId = (process.env.RAPIDOREACH_APP_ID || '').trim();
  const appKey = (process.env.RAPIDOREACH_APP_KEY || '').trim();

  if (!uid || !appId || !appKey) {
    return res.status(400).send('Missing uid or RapidoReach env config');
  }

  const base = `${uid}-${appId}`;
  const checksum = crypto.createHash('md5').update(`${base}-${appKey}`).digest('hex');
  const fullUserId = encodeURIComponent(`${base}-${checksum}`);

  return res.redirect(302, `https://www.rapidoreach.com/ofw/?userId=${fullUserId}`);
};
