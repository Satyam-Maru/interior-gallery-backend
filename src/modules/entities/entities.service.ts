import { FastifyInstance } from 'fastify';
import { PartyService } from '../parties/parties.service';

export * from '../parties/parties.service';

export class EntityService extends PartyService {
  constructor(fastify: FastifyInstance) {
    super(fastify);
  }

  async getAllEntities(companyId: string) {
    return this.getAllParties(companyId);
  }

  async createEntity(data: any) {
    return this.createParty(data);
  }

  async updateEntity(id: number, data: any, companyId: string) {
    return this.updateParty(id, data, companyId);
  }
}
