import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { initializeDatabase } from '@/lib/db/init';
import { schema } from '@/lib/db';
import {
  ensureBootstrapAdminAccount,
  loginUserAccount,
  registerUserAccount,
  type AuthServiceDeps,
} from '@/lib/auth/service';

function freshDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema }) as unknown as NonNullable<AuthServiceDeps['db']>;
  return { sqlite, db };
}

const ADMIN_EMAIL = 'Owner.Admin@Example.com';
const ADMIN_PASSWORD = 'AdminPass2026';

describe('Admin bootstrap (ELEVN_ADMIN_EMAIL)', () => {
  it('does nothing when ELEVN_ADMIN_EMAIL is not set', () => {
    const { sqlite, db } = freshDb();
    const res = ensureBootstrapAdminAccount({ db, sqlite, env: {} });
    assert.deepEqual(res, { status: 'disabled' });
    assert.equal(db.select().from(schema.users).all().length, 0);
  });

  it('creates the admin account on a fresh database and lets it log in', () => {
    const { sqlite, db } = freshDb();
    const res = ensureBootstrapAdminAccount({
      db,
      sqlite,
      env: { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL, ELEVN_ADMIN_PASSWORD: ADMIN_PASSWORD },
    });
    assert.equal(res.status, 'created');

    const user = db.select().from(schema.users).where(eq(schema.users.email, 'owner.admin@example.com')).get();
    assert.ok(user, 'admin user stored with normalized email');
    assert.equal(user.role, 'admin');

    // The session issued internally by registration must not stay usable.
    const sessions = db.select().from(schema.userSessions).where(eq(schema.userSessions.userId, user.id)).all();
    assert.ok(sessions.length > 0 && sessions.every((s) => s.revokedAt !== null));

    const login = loginUserAccount({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, { db, sqlite });
    assert.equal(login.ok, true);
    if (login.ok) assert.equal(login.user.role, 'admin');
  });

  it('blocks a visitor from registering the admin address after bootstrap', () => {
    const { sqlite, db } = freshDb();
    ensureBootstrapAdminAccount({
      db,
      sqlite,
      env: { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL, ELEVN_ADMIN_PASSWORD: ADMIN_PASSWORD },
    });
    const squat = registerUserAccount(
      { email: ADMIN_EMAIL.toLowerCase(), name: 'Squatter', password: 'Squatter2026' },
      { db, sqlite }
    );
    assert.equal(squat.ok, false);
    if (!squat.ok) assert.equal(squat.status, 409);
  });

  it('promotes an existing account without changing its password, and is idempotent', () => {
    const { sqlite, db } = freshDb();
    const reg = registerUserAccount(
      { email: ADMIN_EMAIL, name: 'Owner', password: 'OriginalPass1' },
      { db, sqlite }
    );
    assert.equal(reg.ok, true);
    if (!reg.ok) return;
    assert.equal(reg.user.role, 'athlete');

    const env = { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL, ELEVN_ADMIN_PASSWORD: ADMIN_PASSWORD };
    assert.equal(ensureBootstrapAdminAccount({ db, sqlite, env }).status, 'promoted');
    assert.equal(ensureBootstrapAdminAccount({ db, sqlite, env }).status, 'unchanged');

    const role = db.select().from(schema.users).where(eq(schema.users.id, reg.user.id)).get()?.role;
    assert.equal(role, 'admin');
    assert.equal(loginUserAccount({ email: ADMIN_EMAIL, password: 'OriginalPass1' }, { db, sqlite }).ok, true);
    assert.equal(loginUserAccount({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, { db, sqlite }).ok, false);
  });

  it('leaves other accounts as athletes', () => {
    const { sqlite, db } = freshDb();
    ensureBootstrapAdminAccount({
      db,
      sqlite,
      env: { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL, ELEVN_ADMIN_PASSWORD: ADMIN_PASSWORD },
    });
    const other = registerUserAccount(
      { email: 'visitor@example.com', name: 'Visitor', password: 'Visitor2026' },
      { db, sqlite }
    );
    assert.equal(other.ok, true);
    if (other.ok) assert.equal(other.user.role, 'athlete');
  });

  it('refuses to create the account with a missing or weak password', () => {
    const { sqlite, db } = freshDb();
    assert.equal(
      ensureBootstrapAdminAccount({ db, sqlite, env: { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL } }).status,
      'invalid'
    );
    assert.equal(
      ensureBootstrapAdminAccount({
        db,
        sqlite,
        env: { ELEVN_ADMIN_EMAIL: ADMIN_EMAIL, ELEVN_ADMIN_PASSWORD: 'short' },
      }).status,
      'invalid'
    );
    assert.equal(
      ensureBootstrapAdminAccount({
        db,
        sqlite,
        env: { ELEVN_ADMIN_EMAIL: 'not-an-email', ELEVN_ADMIN_PASSWORD: ADMIN_PASSWORD },
      }).status,
      'invalid'
    );
    assert.equal(db.select().from(schema.users).all().length, 0);
  });
});
