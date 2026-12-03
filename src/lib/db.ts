import path from 'path'
import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

/**
 * Absolute SQLite URL anchored to `<project>/db/cuttiko.db`.
 *
 * Runtime override (datasources) keeps the database location correct no
 * matter where `prisma generate` ran, so no .env file is required on any
 * machine. Override the file location with CUTTIKO_DB_FILE if needed.
 */
const databaseUrl = `file:${process.env.CUTTIKO_DB_FILE ?? path.join(process.cwd(), 'db', 'cuttiko.db')}`

export const db =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasources: {
      db: { url: databaseUrl },
    },
    log: ['query'],
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db