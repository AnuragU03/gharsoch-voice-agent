const { MongoClient } = require('mongodb');

(async () => {
  const url = process.env.DATABASE_URL || process.argv[2];
  if (!url) { console.error('Pass DATABASE_URL as env or arg'); process.exit(1); }
  const c = new MongoClient(url);
  await c.connect();
  const db = c.db('test');
  const total = await db.collection('properties').countDocuments({});
  const live = await db.collection('properties').countDocuments({ is_deleted: { $ne: true } });
  console.log('Total properties:', total);
  console.log('Live properties (not deleted):', live);
  await c.close();
})().catch(e => { console.error(e); process.exit(1); });
