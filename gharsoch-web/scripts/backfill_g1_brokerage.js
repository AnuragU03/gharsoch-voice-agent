/**
 * G1 Commit 7 — Backfill broker_id on appointments and calls
 *
 * Pre-existing V2 prod docs may lack broker_id. This script backfills it
 * from the linked lead.broker_id so multi-tenant filtering is universal
 * before G2 starts wiring routes.
 *
 * Usage:
 *   node scripts/backfill_g1_brokerage.js              # dry-run (default)
 *   node scripts/backfill_g1_brokerage.js --apply       # perform updates
 *
 * Output: backfill_g1_report.json
 */

require('dotenv').config();
const { MongoClient, ObjectId } = require('mongodb');
const fs = require('fs');

const BATCH_SIZE = 200;
const THROTTLE_MS = 200;
const DRY_RUN = !process.argv.includes('--apply');

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function backfillCollection(db, collectionName, report) {
  const collection = db.collection(collectionName);
  const leadsCol = db.collection('leads');

  const missing = await collection
    .find({
      $or: [
        { broker_id: { $exists: false } },
        { broker_id: null },
        { broker_id: '' },
      ],
      lead_id: { $exists: true, $nin: [null, ''] },
    })
    .toArray();

  console.log(`\n📦 ${collectionName}: ${missing.length} docs missing broker_id`);

  const result = {
    total_missing: missing.length,
    applied: 0,
    skipped_orphan: 0,
    skipped_invalid_id: 0,
    errors: 0,
    error_details: [],
  };

  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);

    for (const doc of batch) {
      try {
        const leadId = String(doc.lead_id);

        // Try to find the lead — handle both ObjectId and string lead_id formats
        let lead = null;
        if (ObjectId.isValid(leadId)) {
          lead = await leadsCol.findOne(
            { _id: new ObjectId(leadId) },
            { projection: { broker_id: 1 } }
          );
        }
        // Fallback: try string match
        if (!lead) {
          lead = await leadsCol.findOne(
            { _id: leadId },
            { projection: { broker_id: 1 } }
          );
        }

        if (!lead || !lead.broker_id) {
          result.skipped_orphan++;
          continue;
        }

        if (DRY_RUN) {
          result.applied++;
        } else {
          await collection.updateOne(
            { _id: doc._id },
            {
              $set: {
                broker_id: lead.broker_id,
                updated_at: new Date(),
              },
            }
          );
          result.applied++;
        }
      } catch (err) {
        result.errors++;
        result.error_details.push({
          doc_id: String(doc._id),
          error: err.message,
        });
      }
    }

    // Throttle to avoid Cosmos DB RU pressure (16500 error pattern)
    if (i + BATCH_SIZE < missing.length) {
      await sleep(THROTTLE_MS);
    }
  }

  report[collectionName] = result;
  console.log(
    `  ${DRY_RUN ? '🔍 DRY RUN' : '✅ APPLIED'}: ${result.applied} updated, ` +
    `${result.skipped_orphan} orphans skipped, ${result.errors} errors`
  );
}

async function main() {
  const uri = process.env.DATABASE_URL;
  if (!uri) {
    console.error('❌ DATABASE_URL is not set');
    process.exit(1);
  }

  console.log(`\n🚀 G1 Broker ID Backfill — ${DRY_RUN ? 'DRY RUN' : 'APPLYING'}`);
  console.log('='.repeat(50));

  const client = new MongoClient(uri);
  const report = { mode: DRY_RUN ? 'dry_run' : 'apply', timestamp: new Date().toISOString() };

  try {
    await client.connect();
    const db = client.db();

    await backfillCollection(db, 'appointments', report);
    await backfillCollection(db, 'calls', report);

    // Write report
    const reportPath = './backfill_g1_report.json';
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`\n📄 Report written to ${reportPath}`);
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('❌ Fatal error:', err.message);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();

/*
 * ROLLBACK: To undo the backfill, run the following against each collection:
 *
 *   const report = require('./backfill_g1_report.json');
 *   // For each collection with applied > 0:
 *   db.collection('appointments').updateMany(
 *     { broker_id: { $exists: true } },
 *     { $unset: { broker_id: '' } }
 *   );
 *   // WARNING: This unsets ALL broker_id values, including those set by
 *   // Phase 11.5 stamping. Only use if you are certain the backfill
 *   // introduced incorrect values. A safer approach is to track the
 *   // specific _id values that were updated and $unset only those.
 */
