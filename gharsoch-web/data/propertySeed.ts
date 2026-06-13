import type { Property } from '@/models/Property'

type SeedProperty = Omit<Property, '_id'>

const now = new Date()

/**
 * GharSoch demo inventory — Mumbai, Navi Mumbai & Thane ONLY.
 *
 * ~100 realistic synthetic listings generated deterministically (no randomness,
 * so reseeds are stable) across real localities/builders. Replace with the
 * broker's actual inventory when available — the shape matches the Property model
 * including the call-corpus pitch fields the voice agent quotes on calls.
 *
 * Price bands reflect the Mumbai market: 1BHK ~70L–1.4Cr, 2BHK ~1.3–2.6Cr,
 * 3BHK ~2.4–4.8Cr, 4BHK ~4.5–8Cr. The generic warm-call pitch (2–4 BHK, ₹2–5 Cr)
 * is configured separately as a brokerage setting.
 */

interface Area {
  city: 'Mumbai' | 'Navi Mumbai' | 'Thane'
  locality: string
  // price multiplier vs a baseline (captures locality premium)
  premium: number
}

const AREAS: Area[] = [
  // Mumbai (western + central + south)
  { city: 'Mumbai', locality: 'Bandra West', premium: 1.7 },
  { city: 'Mumbai', locality: 'Andheri West', premium: 1.25 },
  { city: 'Mumbai', locality: 'Andheri East', premium: 1.1 },
  { city: 'Mumbai', locality: 'Powai', premium: 1.3 },
  { city: 'Mumbai', locality: 'Goregaon East', premium: 1.05 },
  { city: 'Mumbai', locality: 'Malad West', premium: 1.0 },
  { city: 'Mumbai', locality: 'Kandivali East', premium: 0.95 },
  { city: 'Mumbai', locality: 'Borivali West', premium: 0.98 },
  { city: 'Mumbai', locality: 'Chembur', premium: 1.15 },
  { city: 'Mumbai', locality: 'Worli', premium: 2.1 },
  { city: 'Mumbai', locality: 'Lower Parel', premium: 1.9 },
  { city: 'Mumbai', locality: 'Mulund West', premium: 1.0 },
  { city: 'Mumbai', locality: 'Ghatkopar East', premium: 1.05 },
  { city: 'Mumbai', locality: 'Vikhroli', premium: 1.0 },
  // Navi Mumbai
  { city: 'Navi Mumbai', locality: 'Vashi', premium: 0.85 },
  { city: 'Navi Mumbai', locality: 'Kharghar', premium: 0.7 },
  { city: 'Navi Mumbai', locality: 'Nerul', premium: 0.82 },
  { city: 'Navi Mumbai', locality: 'Panvel', premium: 0.6 },
  { city: 'Navi Mumbai', locality: 'Airoli', premium: 0.78 },
  { city: 'Navi Mumbai', locality: 'Ulwe', premium: 0.55 },
  // Thane
  { city: 'Thane', locality: 'Ghodbunder Road', premium: 0.72 },
  { city: 'Thane', locality: 'Majiwada', premium: 0.8 },
  { city: 'Thane', locality: 'Kolshet', premium: 0.75 },
  { city: 'Thane', locality: 'Manpada', premium: 0.78 },
]

const BUILDERS = [
  'Lodha Group', 'Godrej Properties', 'Hiranandani', 'Oberoi Realty', 'Kalpataru',
  'Runwal', 'Rustomjee', 'Piramal Realty', 'Dosti Realty', 'Mahindra Lifespaces',
  'Wadhwa Group', 'Sunteck Realty', 'Raheja', 'Adani Realty',
]

const FACINGS = ['east', 'west', 'north', 'north-east', 'sea-facing', 'garden-facing']
const FURNISHINGS = [
  'unfurnished', 'semi-furnished (modular kitchen, wardrobes)',
  'fully furnished (ACs, modular kitchen, wardrobes)', 'semi-furnished (3 ACs, basic fittings)',
]
const URGENCIES = ['', '', 'seller relocating — moderately pressed', 'NRI seller, wants quick close', '']

// Per-BHK baselines (₹) and carpet (sqft) before locality premium.
const CONFIGS = [
  { type: '1BHK', bedrooms: 1, basePrice: 9_000_000, baseCarpet: 420 },
  { type: '2BHK', bedrooms: 2, basePrice: 17_000_000, baseCarpet: 680 },
  { type: '3BHK', bedrooms: 3, basePrice: 32_000_000, baseCarpet: 1050 },
  { type: '4BHK', bedrooms: 4, basePrice: 58_000_000, baseCarpet: 1550 },
]

const AMENITY_POOL = [
  'Clubhouse', 'Swimming Pool', 'Gym', '24x7 Security', 'Landscaped Gardens',
  'Children Play Area', 'Jogging Track', 'Power Backup', 'Covered Parking',
  'Indoor Games', 'Rooftop Deck', 'EV Charging',
]

function round(n: number, to: number) {
  return Math.round(n / to) * to
}

function build(): SeedProperty[] {
  const out: SeedProperty[] = []
  let i = 0
  for (const area of AREAS) {
    // Each area gets a deterministic spread of configs (→ ~100 total listings).
    const configCount = area.premium >= 1.3 ? 5 : area.premium >= 0.8 ? 4 : 3
    for (let c = 0; c < configCount; c++) {
      const cfg = CONFIGS[(i + c) % CONFIGS.length]
      const builder = BUILDERS[i % BUILDERS.length]
      const facing = FACINGS[i % FACINGS.length]
      const furnishing = FURNISHINGS[i % FURNISHINGS.length]
      const urgency = URGENCIES[i % URGENCIES.length]
      const floor = 3 + ((i * 7) % 28)

      const price = round(cfg.basePrice * area.premium, 100000)
      const carpet = Math.round(cfg.baseCarpet * (0.95 + (i % 5) * 0.03))
      const builtup = Math.round(carpet * 1.35)
      const askPrice = round(price * 1.06, 100000) // sellers ask ~6% above realistic
      const closeMin = round(price * 0.98, 100000)
      const closeMax = round(price * 1.02, 100000)
      const maintenance = round(2000 + carpet * (area.premium >= 1.3 ? 6 : 4), 500)
      const balconies = cfg.bedrooms >= 3 ? 2 : 1

      const amenities = AMENITY_POOL.filter((_, idx) => (idx + i) % 3 !== 2).slice(0, 8)

      out.push({
        city: area.city,
        builder,
        title: `${builder.split(' ')[0]} ${area.locality.split(' ')[0]} ${cfg.type}`,
        type: cfg.type,
        location: `${area.locality}, ${area.city}`,
        price,
        area_sqft: builtup,
        bedrooms: cfg.bedrooms,
        status: 'available',
        images: [],
        amenities,
        description: `${cfg.type} in ${area.locality}, ${area.city}. ${carpet} sq ft carpet on the ${floor}th floor, ${facing}-facing. ${furnishing}. Well-connected, ready inventory — ideal for site visits.`,
        carpet_area_sqft: carpet,
        floor,
        facing,
        ask_price: askPrice,
        close_price_min: closeMin,
        close_price_max: closeMax,
        maintenance_monthly: maintenance,
        furnishing,
        balconies,
        seller_urgency: urgency || null,
        rent_monthly: null,
        created_at: now,
        updated_at: now,
      })
      i++
    }
  }
  return out
}

const SEED_PROPERTIES: SeedProperty[] = build()

export default SEED_PROPERTIES
export { SEED_PROPERTIES }
