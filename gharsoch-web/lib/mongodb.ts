import { MongoClient, Db, Collection, Document } from 'mongodb'

const uri = process.env.DATABASE_URL || ''

/**
 * Canonical database name for the whole app.
 *
 * Historically the service layer hardcoded `db('test')` while getDb()/getCollection()
 * relied on the connection-string default DB. When those two differ (e.g. a URI with a
 * `/gharsoch` path) reads and writes silently split across two databases. Resolving the
 * name from a single env var here — and using it everywhere — keeps the whole app on one DB.
 *
 * Default 'test' preserves existing production behaviour (the service layer + the MongoDB
 * driver default both resolve to 'test'). Override per-environment with MONGODB_DB
 * (e.g. local dev sets MONGODB_DB=gharsoch to match locally-seeded data).
 */
export const DB_NAME = process.env.MONGODB_DB || 'test'
const options: Record<string, any> = {
  // Explicit TLS config for MongoDB Atlas (fixes OpenSSL handshake errors on Windows)
  tls: true,
  tlsAllowInvalidCertificates: true,
  tlsAllowInvalidHostnames: true,
  // Connection pool settings for dev
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 10000,
}

let client: MongoClient
let clientPromise: Promise<MongoClient>

if (!process.env.DATABASE_URL && process.env.NODE_ENV === 'production' && typeof window === 'undefined') {
  console.warn('WARNING: DATABASE_URL is missing. Database connections will fail at runtime.')
}

if (process.env.NODE_ENV === 'development') {
  // In development mode, use a global variable so that the value
  // is preserved across module reloads caused by HMR (Hot Module Replacement).
  let globalWithMongo = global as typeof globalThis & {
    _mongoClientPromise?: Promise<MongoClient>
  }

  if (!globalWithMongo._mongoClientPromise) {
    client = new MongoClient(uri, options)
    globalWithMongo._mongoClientPromise = client.connect()
  }
  clientPromise = globalWithMongo._mongoClientPromise
} else {
  // In production mode, it's best to not use a global variable.
  client = new MongoClient(uri, options)
  clientPromise = client.connect()
}

export default clientPromise

export async function getDb(): Promise<Db> {
  const client = await clientPromise
  return client.db(DB_NAME)
}

export async function getCollection<T extends Document = Document>(collectionName: string): Promise<Collection<T>> {
  const db = await getDb()
  return db.collection<T>(collectionName)
}
