import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

// Private storage for doctor certificates.
export function s3Storage(bucket) {
  const s3 = new S3Client({});
  return {
    async put(key, body, contentType) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async get(key) {
      const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return Buffer.from(await result.Body.transformToByteArray());
    },
  };
}
