/**
 * Copy the selected photos to R2, at the same keys as on disk (media/photo/{media_id}/sm.jpg).
 *
 *   bun run media:upload
 *
 * Needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET in pipeline/.env.
 * Files already in the bucket are skipped: a key never changes content, because a new photo
 * gets a new media_id.
 */
import { existsSync } from "node:fs";
import { photoKey } from "@parava/shared";
import { S3Client } from "bun";
import { Db } from "../db/duck.ts";
import { dbFile, defaultPaths, localKey } from "../db/paths.ts";

function r2(): S3Client {
  const need = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"];
  const [account, accessKeyId, secretAccessKey, bucket] = need.map((k) => process.env[k] ?? "");
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length || !account || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(`Set ${missing.join(", ")} in pipeline/.env (see .env.example)`);
  }
  return new S3Client({
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
  });
}

if (import.meta.main) {
  try {
    const p = defaultPaths();
    const s3 = r2();
    const db = await Db.open(dbFile(p, "content"), { readOnly: true });
    const ids = (
      await db.rows<{ media_id: string }>(
        "SELECT media_id FROM media WHERE kind = 'photo' AND selected ORDER BY 1",
      )
    ).map((r) => r.media_id);
    db.close();

    let sent = 0;
    let skipped = 0;
    const missing: string[] = [];
    for (const id of ids) {
      for (const size of ["sm", "lg"] as const) {
        const key = photoKey(id, size);
        const file = localKey(p, key);
        if (!existsSync(file)) {
          missing.push(key);
          continue;
        }
        if (await s3.file(key).exists()) {
          skipped++;
          continue;
        }
        await s3.write(key, Bun.file(file), { type: "image/jpeg" });
        sent++;
      }
    }
    console.log(`Uploaded ${sent} files; ${skipped} already in ${process.env.R2_BUCKET}`);
    if (missing.length) {
      console.warn(
        `${missing.length} files not on disk; run media:fetch --refresh. e.g. ${missing[0]}`,
      );
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
