import { config } from 'dotenv';
config();

async function run() {
  const { calendar } = await import('./lib/googleCalendar');
  try {
    // Only query events, as the scope is limited to calendar.events
    const r = await calendar.events.list({
      calendarId: 'primary',
      maxResults: 1,
    });
    console.log('✓ OK, connected successfully! Events found:', r.data.items?.length);
  } catch (e: any) {
    console.error('✗ FAIL:', e.message);
    if (e.response && e.response.data) {
      console.error('Details:', e.response.data);
    }
  }
}
run();
