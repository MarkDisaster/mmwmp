import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { NestFactory } from '@nestjs/core';

const placeholderSecret = (name: string) => `openapi-placeholder-${name}`.padEnd(32, '-');

Object.assign(process.env, {
   NODE_ENV: 'development',
   APP_ENV: 'development',
   JWT_SECRET: placeholderSecret('JWT_SECRET'),
   JWT_REFRESH_SECRET: placeholderSecret('JWT_REFRESH_SECRET'),
   REVALIDATE_SECRET: placeholderSecret('REVALIDATE_SECRET'),
   PREVIEW_URL_SIGNING_KEY: placeholderSecret('PREVIEW_URL_SIGNING_KEY'),
   PREVIEW_API_TOKEN: placeholderSecret('PREVIEW_API_TOKEN'),
   ADMIN_URL: 'http://localhost:3147',
   WEB_URL: 'http://localhost:3047',
   DATABASE_URL: 'postgresql://openapi:openapi@127.0.0.1:1/openapi',
   REDIS_URL: 'redis://127.0.0.1:1',
   R2_BUCKET: 'openapi',
   R2_PUBLIC_URL: 'http://localhost',
   R2_ENDPOINT: 'http://localhost',
   R2_ACCESS_KEY_ID: 'openapi',
   R2_SECRET_ACCESS_KEY: 'openapi',
   RESEND_API_KEY: 'openapi',
   EMAIL_FROM: 'openapi@localhost',
});

const generate = async () => {
   const output = process.argv[2];
   if (!output) {
      throw new Error('Usage: node dist/src/generate-openapi <output file>');
   }

   const { AppModule } = await import('./app.module');
   const { buildOpenApiDocument } = await import('./config/swagger');

   const app = await NestFactory.create(AppModule, { logger: ['error'] });
   const document = buildOpenApiDocument(app);

   const target = path.resolve(process.cwd(), output);
   writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
   process.stdout.write(`OpenAPI document written to ${target}\n`);
};

generate()
   .then(() => process.exit(0))
   .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exit(1);
   });
