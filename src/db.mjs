import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { scryptSync, randomBytes } from "node:crypto";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

export function openDatabase(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  const db = new DatabaseSync(resolve(dataDir, "streetframe.sqlite"));
  chmodSync(resolve(dataDir, "streetframe.sqlite"), 0o600);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(schema);
  return db;
}

export function bootstrapAdmin(db, email, password) {
  if (!email || !password) return false;
  if (password.length < 12) throw new Error("The bootstrap administrator password must contain at least 12 characters.");
  const normalizedEmail = email.trim().toLowerCase();
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(normalizedEmail);
  if (existing) return false;
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  db.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, password_salt, role, status)
     VALUES (lower(hex(randomblob(16))), ?, 'STREETFRAME Admin', ?, ?, 'admin', 'approved')`,
  ).run(normalizedEmail, hash, salt);
  return true;
}
