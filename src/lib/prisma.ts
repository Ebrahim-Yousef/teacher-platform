import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import path from "path";

const prismaClientSingleton = () => {
  const tursoUrl = process.env.TURSO_DATABASE_URL;
  const tursoAuthToken = process.env.TURSO_AUTH_TOKEN;

  let adapter: PrismaLibSql;

  if (tursoUrl) {
    if (!tursoAuthToken) {
      throw new Error("TURSO_AUTH_TOKEN is required when using Turso.");
    }

    adapter = new PrismaLibSql({
      url: tursoUrl,
      authToken: tursoAuthToken,
    });
  } else {
    if (process.env.VERCEL) {
      throw new Error("Turso environment variables are missing on Vercel.");
    }

    const localDbPath = path.resolve(process.cwd(), "prisma", "dev.db");
    const dbUrl = process.env.DATABASE_URL || `file:${localDbPath}`;

    adapter = new PrismaLibSql({ url: dbUrl });
  }

  return new PrismaClient({ adapter });
};

declare global {
  var prismaGlobal: undefined | ReturnType<typeof prismaClientSingleton>;
}

export const prisma = globalThis.prismaGlobal ?? prismaClientSingleton();

if (process.env.NODE_ENV !== "production") {
  globalThis.prismaGlobal = prisma;
}
