const { MongoClient, ObjectId } = require('mongodb');
require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

async function runTests() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI not found');
    process.exit(1);
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db('test');

    console.log('=== TEST 2: Index Counts ===');
    const actionItemsIndexes = await db.collection('action_items').indexes();
    const paymentsIndexes = await db.collection('payments').indexes();
    const whatsappLogIndexes = await db.collection('whatsapp_log').indexes();
    
    console.log(`action_items indexes: ${actionItemsIndexes.length} (Expected 6)`);
    console.log(`payments indexes: ${paymentsIndexes.length} (Expected 5)`);
    console.log(`whatsapp_log indexes: ${whatsappLogIndexes.length} (Expected 5)`);

    console.log('\n=== TEST 7: WhatsApp Dry Run ===');
    // Simulate Vapi payload to send_whatsapp
    const fetch = (await import('node-fetch')).default;
    const res = await fetch('http://localhost:3000/api/vapi/tools/send-whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          call: { id: 'synthetic-call-id', customer: { number: '+919999903154' } },
          toolCalls: [{
            id: 'synthetic-tool-call',
            function: {
              name: 'send_whatsapp',
              arguments: { message_type: 'appointment_confirmation' }
            }
          }]
        }
      })
    });
    
    if (res.ok) {
      console.log('POST /api/vapi/tools/send-whatsapp succeeded');
      const latestLog = await db.collection('whatsapp_log').findOne(
        { vapi_call_id: 'synthetic-call-id' },
        { sort: { created_at: -1 } }
      );
      if (latestLog) {
        console.log(`whatsapp_log written. delivery_status='${latestLog.delivery_status}' (Expected 'dry_run')`);
      } else {
        console.log('whatsapp_log row not found!');
      }
    } else {
      console.log('POST failed:', res.status, await res.text());
      console.log('Note: Local server might not be running for Test 7.');
    }

  } catch (err) {
    console.error('Error:', err);
  } finally {
    await client.close();
  }
}

runTests();
