import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  createBillSchema,
  updateBillSchema,
  createPaymentSchema,
  getBillsQuerySchema,
  createPartyTransactionSchema,
  getPartyTransactionsQuerySchema,
} from './stock.schema';
import {
  createBillHandler,
  updateBillHandler,
  getBillsHandler,
  getBillByIdHandler,
  createPaymentHandler,
  getOutstandingHandler,
  createPartyTransactionHandler,
  getPartyTransactionsHandler,
} from './stock.controller';

export default async function billRoutes(fastify: FastifyInstance) {
  const server = fastify.withTypeProvider<ZodTypeProvider>();

  // POST /api/v1/bills — create a purchase, sell, or return bill
  server.post('/', {
    schema: { body: createBillSchema },
  }, createBillHandler);

  // GET /api/v1/bills — list bills with optional filters
  server.get('/', {
    schema: { querystring: getBillsQuerySchema },
  }, getBillsHandler);

  // GET /api/v1/bills/:id — get a single bill with items, payments & outstanding
  server.get('/:id', getBillByIdHandler);

  // PUT /api/v1/bills/:id — update an existing bill
  server.put('/:id', {
    schema: { body: updateBillSchema },
  }, updateBillHandler);

  // POST /api/v1/bills/payments — record a payment against a bill
  server.post('/payments', {
    schema: { body: createPaymentSchema },
  }, createPaymentHandler);

  // GET /api/v1/bills/outstanding/:partyId — get outstanding for a party
  server.get('/outstanding/:partyId', getOutstandingHandler);
  server.get('/outstanding/entity/:entityId', getOutstandingHandler);

  // POST /api/v1/bills/party-transactions — record a standalone payment/discount
  server.post('/party-transactions', {
    schema: { body: createPartyTransactionSchema },
  }, createPartyTransactionHandler);

  // GET /api/v1/bills/party-transactions — fetch all party transactions for ledger
  server.get('/party-transactions', {
    schema: { querystring: getPartyTransactionsQuerySchema },
  }, getPartyTransactionsHandler);
}
