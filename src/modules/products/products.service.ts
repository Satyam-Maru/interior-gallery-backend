import { FastifyInstance } from 'fastify';
import { CreateProductInput } from './products.schema';
import { withDisplayName } from '../../utils/productDisplay';

export class ProductService {
  constructor(private fastify: FastifyInstance) {}

  async createProduct(data: CreateProductInput & { company_id: string }) {
    const { data: product, error } = await this.fastify.supabase
      .from('products')
      .insert(data)
      .select()
      .single();

    if (error) throw error;
    return withDisplayName(product);
  }

  async getAllProducts(companyId: string) {
    const { data, error } = await this.fastify.supabase
      .from('products')
      .select('*, category(name)')
      .eq('company_id', companyId)
      .order('name');

    if (error) throw error;
    return (data ?? []).map((p: any) => withDisplayName(p));
  }

  async updateProduct(id: number, data: Partial<CreateProductInput>, companyId: string) {
    // company_id is only used for scoping; never let an update move a product to another company
    const { company_id: _ignored, ...updates } = data;
    const { data: product, error } = await this.fastify.supabase
      .from('products')
      .update(updates)
      .eq('id', id)
      .eq('company_id', companyId)
      .select()
      .single();

    if (error) throw error;
    return withDisplayName(product);
  }
}
