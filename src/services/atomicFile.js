import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export async function atomicWriteFile(targetPath, contents) {
  const directory = path.dirname(targetPath);
  await fs.mkdir(directory, { recursive: true });
  const tempPath = path.join(directory, `${path.basename(targetPath)}.${randomUUID()}.tmp`);
  const handle = await fs.open(tempPath, "w");
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } catch (err) {
    await handle.close();
    await fs.rm(tempPath, { force: true });
    throw err;
  }
  await handle.close();
  try {
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true });
    throw err;
  }
}

export async function removeTempFiles(directory) {
  let names;
  try {
    names = await fs.readdir(directory);
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  await Promise.all(
    names.filter((name) => name.endsWith(".tmp")).map((name) => fs.rm(path.join(directory, name), { force: true })),
  );
}
