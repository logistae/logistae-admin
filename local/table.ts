/**
 * Creates the action store in local DynamoDB if it is not there yet, with the same keys and
 * four indexes as `ActionStore` in infra/collector.template.yaml. Local only: in AWS the collector
 * stack creates the table.
 */
import { CreateTableCommand, DescribeTableCommand, DynamoDBClient, ResourceNotFoundException } from '@aws-sdk/client-dynamodb';

const endpoint = process.env.DYNAMODB_ENDPOINT;
const tableName = process.env.TABLE_NAME ?? 'complao-action-log';
if (!endpoint) throw new Error('DYNAMODB_ENDPOINT is not set: this script only ever creates a local table.');

// Local DynamoDB accepts any credentials; fixed ones keep the AWS profile out of it.
const client = new DynamoDBClient({ endpoint, region: 'us-east-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });

try {
  await client.send(new DescribeTableCommand({ TableName: tableName }));
  console.log(`[table] ${tableName} already exists at ${endpoint}`);
} catch (e) {
  if (!(e instanceof ResourceNotFoundException)) throw e;
  const keys = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'gsi3pk', 'gsi3sk', 'gsi4pk', 'gsi4sk'];
  const gsi = (n: number) => ({
    IndexName: `gsi${n}`,
    KeySchema: [
      { AttributeName: `gsi${n}pk`, KeyType: 'HASH' as const },
      { AttributeName: `gsi${n}sk`, KeyType: 'RANGE' as const },
    ],
    Projection: { ProjectionType: 'ALL' as const },
  });
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: keys.map((k) => ({ AttributeName: k, AttributeType: 'S' as const })),
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [1, 2, 3, 4].map(gsi),
    }),
  );
  console.log(`[table] created ${tableName} at ${endpoint}`);
}
