import fs from 'fs';
import path from 'path';
import {
  applyBackupRetentionPolicy,
  buildAthleteExportBundle,
  buildAthleteExportCsv,
  createVerifiedBackup,
  readBackupManifest,
  readMigrationHistory,
  resolveBackupDir,
  restoreDatabaseFromBackup,
  verifyManifestBackupById,
  type BackupCategory,
} from '@/services/backup';

const VALID_BACKUP_CATEGORIES = new Set<BackupCategory>([
  'manual',
  'daily',
  'weekly',
  'monthly',
  'pre-migration',
  'pre-restore',
]);

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqArg = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eqArg ? eqArg.slice(flag.length + 1) : undefined;
}

async function main() {
  const command = (process.argv[2] || '').toLowerCase();

  switch (command) {
    case 'create': {
      const rawCategory = getArg('--category');
      if (rawCategory && !VALID_BACKUP_CATEGORIES.has(rawCategory as BackupCategory)) {
        console.error(
          `Invalid --category "${rawCategory}". Expected: manual | daily | weekly | monthly | pre-migration | pre-restore`
        );
        process.exit(1);
      }
      const category: BackupCategory = (rawCategory as BackupCategory | undefined) ?? 'manual';
      const outcome = await createVerifiedBackup({ category });
      if (!outcome.ok) {
        console.error('Backup failed:', outcome.error);
        process.exit(1);
      }
      console.log(JSON.stringify({ success: true, entry: outcome.entry, filePath: outcome.filePath }, null, 2));
      break;
    }

    case 'list': {
      const backupDir = resolveBackupDir();
      const manifest = readBackupManifest(backupDir);
      const migrations = readMigrationHistory(backupDir);
      console.log(JSON.stringify({ backupDir, backups: manifest.backups, migrations }, null, 2));
      break;
    }

    case 'verify': {
      const id = getArg('--id');
      if (!id) {
        console.error('Missing --id=<backupId>');
        process.exit(1);
      }
      const res = verifyManifestBackupById(id);
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(1);
      break;
    }

    case 'retention': {
      const dryRun = process.argv.includes('--dry-run');
      const report = applyBackupRetentionPolicy({ dryRun });
      console.log(JSON.stringify(report, null, 2));
      break;
    }

    case 'restore': {
      const id = getArg('--id');
      const confirmed = process.argv.includes('--confirm');
      if (!id || !confirmed) {
        console.error('Usage: tsx src/scripts/backup-cli.ts restore --id <backupId> --confirm');
        process.exit(1);
      }
      const report = await restoreDatabaseFromBackup({ backupId: id });
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exit(1);
      break;
    }

    case 'export': {
      const athleteId = getArg('--athlete') || 'athlete-primary';
      const dataClass = (getArg('--class')?.toUpperCase() === 'DEMO' ? 'DEMO' : 'REAL') as 'REAL' | 'DEMO';
      const format = getArg('--format')?.toLowerCase() === 'csv' ? 'csv' : 'json';
      const outPath = getArg('--out');

      const content =
        format === 'csv'
          ? buildAthleteExportCsv({ athleteId, dataClass })
          : JSON.stringify(buildAthleteExportBundle({ athleteId, dataClass }), null, 2);

      if (outPath) {
        const resolved = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, content, 'utf8');
        console.log(`Exported ${dataClass} data for ${athleteId} to ${resolved}`);
      } else {
        console.log(content);
      }
      break;
    }

    default:
      console.error(
        'Commands: create | list | verify --id <id> | retention [--dry-run] | restore --id <id> --confirm | export [--athlete <id>] [--class REAL|DEMO] [--format json|csv] [--out <file>]'
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'CLI error');
  process.exit(1);
});
