// npm run docs:openapi: writes the OpenAPI spec to postman/esim-platform.openapi.json (Postman: Import ->
// OpenAPI). Runs Nest in preview mode: nothing connects to a database and no settings are needed.
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { createOpenApiDocument } from '../src/docs/openapi';

async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, { preview: true, logger: ['error'], abortOnError: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  const doc = createOpenApiDocument(app);
  let root = __dirname;
  while (!fs.existsSync(path.join(root, 'package.json'))) root = path.dirname(root);
  const out = path.join(root, 'postman', 'esim-platform.openapi.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  const ops = Object.values(doc.paths).reduce((n, item) => n + ['get', 'post', 'put', 'patch', 'delete'].filter((m) => m in item).length, 0);
  console.log(`Wrote ${path.relative(root, out)}: ${ops} operations`);
  await app.close();
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
