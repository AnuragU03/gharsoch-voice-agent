import 'dotenv/config';
import { createCalendarEvent } from './lib/services/googleCalendarService';

createCalendarEvent('6a01da7ae0391da9c110d91d', {
  broker_id: '6a01da7ae0391da9c110d91d',
  lead_name: 'Test Lead',
  lead_phone: '+919999981350',
  property_title: 'Test Property',
  property_location: 'Test',
  scheduled_at: new Date(Date.now() + 86400000),
  duration_minutes: 30,
  notes: 'Diagnostic test'
} as any).then(r => {
  console.log('Result:', r);
  process.exit(0);
}).catch(e => {
  console.error('Error:', e.message);
  process.exit(1);
});
