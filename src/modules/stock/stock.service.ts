import { FastifyInstance } from 'fastify';
import {
  CreateBillInput,
  UpdateBillInput,
  CreatePaymentInput,
  GetBillsQuery,
  CreatePartyTransactionInput,
  GetPartyTransactionsQuery,
} from './stock.schema';

export class BillService {
  constructor(private fastify: FastifyInstance) {}

  // -------------------------------------------------------------------------
  // Utility: apply sequential percentage discounts to an amount
  // e.g. amount=1000, discounts=[10,5] → 1000 * 0.90 * 0.95 = 855
  // -------------------------------------------------------------------------
  private applyDiscounts(amount: number, discounts: number[]): number {
    return discounts.reduce((acc, pct) => acc * (1 - pct / 100), amount);
  }

  // Net = discounted total + CGST + SGST (on discounted total) + freight + round_off
  private computeNetAmount(
    total: number,
    discounts: number[],
    extra: {
      is_gst_bill?: boolean | null;
      cgst_percent?: number | null;
      sgst_percent?: number | null;
      freight_charges?: number | null;
      round_off?: number | null;
    }
  ): number {
    const afterDiscount = this.applyDiscounts(total, discounts);
    const gstPct = extra.is_gst_bill
      ? Number(extra.cgst_percent ?? 0) + Number(extra.sgst_percent ?? 0)
      : 0;
    return Math.max(
      0,
      afterDiscount +
        afterDiscount * (gstPct / 100) +
        Number(extra.freight_charges ?? 0) +
        Number(extra.round_off ?? 0)
    );
  }

  // -------------------------------------------------------------------------
  // Create Bill (purchase | sell | purchase_return | sell_return)
  // -------------------------------------------------------------------------
  async createBill(data: CreateBillInput) {
    const { supabase } = this.fastify;
    const partyId = (data.party_id ?? data.entity_id)!;

    // --- Validate return references original bill (optional) ---
    if (data.original_bill_id) {
      if (data.type !== 'purchase_return' && data.type !== 'sell_return') {
        throw new Error(`original_bill_id is only valid for return transactions.`);
      }
      const { data: originalBill, error: origError } = await supabase
        .from('bills')
        .select('id, type, party_id, bill_items(*, products(name, size))')
        .eq('id', data.original_bill_id)
        .single();

      if (origError || !originalBill) {
        throw new Error(`Original bill #${data.original_bill_id} not found.`);
      }

      // Validate return type matches original bill type
      const expectedOriginal =
        data.type === 'purchase_return' ? 'purchase' : 'sell';
      if (originalBill.type !== expectedOriginal) {
        throw new Error(
          `Cannot create ${data.type} against a '${originalBill.type}' bill.`
        );
      }

      // Validate party matches original bill's party
      if (partyId !== originalBill.party_id) {
        throw new Error(
          `Party ID ${partyId} does not match original bill's party (ID ${originalBill.party_id}).`
        );
      }

      // Query all existing return bills for this original bill
      const { data: prevReturns, error: prevRetError } = await supabase
        .from('bills')
        .select('id, bill_items(product_id, quantity)')
        .eq('original_bill_id', data.original_bill_id);

      if (prevRetError) throw prevRetError;

      const alreadyReturnedMap = new Map<number, number>();
      for (const ret of prevReturns ?? []) {
        for (const bi of (ret.bill_items as any[]) ?? []) {
          const prev = alreadyReturnedMap.get(bi.product_id) || 0;
          alreadyReturnedMap.set(bi.product_id, prev + Number(bi.quantity));
        }
      }

      // Map original bill items by product_id
      const origItemMap = new Map<number, any>(
        (originalBill.bill_items ?? []).map((bi: any) => [bi.product_id, bi])
      );

      // Validate every item in this return bill against original bill items
      for (const item of data.items) {
        const origItem = origItemMap.get(item.product_id);
        if (!origItem) {
          throw new Error(
            `Product ID ${item.product_id} was not in original bill #${data.original_bill_id}. Only original bill items can be returned.`
          );
        }

        const alreadyReturned = alreadyReturnedMap.get(item.product_id) || 0;
        const availableToReturn = Number(origItem.quantity) - alreadyReturned;

        if (item.quantity > availableToReturn + 0.0001) {
          const prodName = origItem.products?.name || `Product #${item.product_id}`;
          throw new Error(
            `Cannot return ${item.quantity} units of "${prodName}". Maximum returnable is ${availableToReturn} (Original: ${origItem.quantity}, Already returned: ${alreadyReturned}).`
          );
        }
      }
    }

    // --- Fetch all products in one query ---
    const productIds = data.items.map((i) => i.product_id);
    const { data: products, error: prodError } = await supabase
      .from('products')
      .select('id, quantity, name')
      .in('id', productIds);

    if (prodError) throw prodError;

    const productMap = new Map<number, { quantity: number; name: string }>(
      (products ?? []).map((p: any) => [
        p.id,
        { quantity: Number(p.quantity), name: p.name },
      ])
    );

    // Verify all requested products exist
    for (const item of data.items) {
      if (!productMap.has(item.product_id)) {
        throw new Error(`Product ID ${item.product_id} not found.`);
      }
    }

    // --- Compute totals ---
    const itemsWithSubtotal = data.items.map((item) => ({
      ...item,
      sub_total: item.quantity * item.price,
    }));

    const totalAmount = itemsWithSubtotal.reduce(
      (acc, i) => acc + i.sub_total,
      0
    );
    const isGst = data.is_gst_bill ?? false;
    const cgstPercent = isGst ? data.cgst_percent ?? 0 : 0;
    const sgstPercent = isGst ? data.sgst_percent ?? 0 : 0;
    const freightCharges = data.freight_charges ?? 0;
    const roundOff = data.round_off ?? 0;
    const netAmount = this.computeNetAmount(totalAmount, data.discounts, {
      is_gst_bill: isGst,
      cgst_percent: cgstPercent,
      sgst_percent: sgstPercent,
      freight_charges: freightCharges,
      round_off: roundOff,
    });

    // --- Insert bill ---
    const billInsertPayload: any = {
      company_id: data.company_id,
      type: data.type,
      party_id: partyId,
      original_bill_id: data.original_bill_id ?? null,
      bill_date: data.bill_date ?? new Date().toISOString(),
      total_amount: totalAmount,
      discounts: data.discounts,
      net_amount: netAmount,
      note: data.note ?? null,
      is_gst_bill: isGst,
      cgst_percent: cgstPercent,
      sgst_percent: sgstPercent,
      invoice_number: data.invoice_number ?? null,
      freight_charges: freightCharges,
      round_off: roundOff,
    };

    let { data: bill, error: billError } = await supabase
      .from('bills')
      .insert(billInsertPayload)
      .select()
      .single();

    if (billError && billError.message?.includes('round_off')) {
      delete billInsertPayload.round_off;
      const retry = await supabase
        .from('bills')
        .insert(billInsertPayload)
        .select()
        .single();
      bill = retry.data;
      billError = retry.error;
    }

    if (billError) throw billError;

    // --- Insert bill items ---
    const billItemsPayload = itemsWithSubtotal.map((item) => ({
      bill_id: bill.id,
      product_id: item.product_id,
      quantity: item.quantity,
      price: item.price,
      sub_total: item.sub_total,
    }));

    const { error: itemsError } = await supabase
      .from('bill_items')
      .insert(billItemsPayload);

    if (itemsError) {
      // Rollback: delete the bill (cascade deletes items)
      await supabase.from('bills').delete().eq('id', bill.id);
      throw itemsError;
    }

    // --- Update product quantities ---
    const quantityUpdates: Promise<any>[] = data.items.map((item) =>
      (async () => {
        const current = productMap.get(item.product_id)!.quantity;
        let newQty: number;

        if (data.type === 'purchase' || data.type === 'sell_return') {
          newQty = current + item.quantity; // stock in
        } else {
          newQty = current - item.quantity; // stock out
        }

        const res = await supabase
          .from('products')
          .update({ quantity: newQty })
          .eq('id', item.product_id);

        if (res.error?.code === '23514' && newQty < 0) {
          return supabase
            .from('products')
            .update({ quantity: 0 })
            .eq('id', item.product_id);
        }

        return res;
      })()
    );

    const updateResults = await Promise.all(quantityUpdates);
    const updateError = updateResults.find((r) => r.error)?.error;

    if (updateError) {
      // Rollback: delete bill (cascades to bill_items)
      await supabase.from('bills').delete().eq('id', bill.id);
      throw new Error(
        'Failed to update product quantities. Transaction rolled back.'
      );
    }

    // --- Return bill with items ---
    const { data: fullBill, error: fullBillError } = await supabase
      .from('bills')
      .select(
        `*, parties(name), bill_items(*, products(name, size))`
      )
      .eq('id', bill.id)
      .single();

    if (fullBillError) throw fullBillError;
    return fullBill;
  }

  // -------------------------------------------------------------------------
  // Update Bill (party, date, note, discounts, items)
  // -------------------------------------------------------------------------
  async updateBill(id: number, data: UpdateBillInput) {
    const { supabase } = this.fastify;

    // 1. Fetch current bill with existing items
    const { data: currentBill, error: billError } = await supabase
      .from('bills')
      .select('*, bill_items(*)')
      .eq('id', id)
      .single();

    if (billError || !currentBill) {
      throw new Error(`Bill #${id} not found.`);
    }

    const billType = currentBill.type;
    const isStockIn = billType === 'purchase' || billType === 'sell_return';

    const partyId = data.party_id ?? data.entity_id ?? currentBill.party_id;
    const billDate = data.bill_date ?? currentBill.bill_date;
    const note = data.note !== undefined ? data.note : currentBill.note;
    const discounts = data.discounts ?? currentBill.discounts ?? [];
    const newItems = data.items;

    // If items are being updated, handle return validations and stock reconciliation
    if (newItems && newItems.length > 0) {
      // Check if any return bills reference this bill
      const { data: prevReturns, error: retErr } = await supabase
        .from('bills')
        .select('id, bill_items(product_id, quantity)')
        .eq('original_bill_id', id);

      if (retErr) throw retErr;

      if (prevReturns && prevReturns.length > 0) {
        const returnedQtyMap = new Map<number, number>();
        for (const ret of prevReturns) {
          for (const bi of (ret.bill_items as any[]) ?? []) {
            const prev = returnedQtyMap.get(bi.product_id) || 0;
            returnedQtyMap.set(bi.product_id, prev + Number(bi.quantity));
          }
        }

        const newItemMap = new Map<number, number>(
          newItems.map((i) => [i.product_id, i.quantity])
        );

        for (const [prodId, returnedQty] of returnedQtyMap.entries()) {
          const newQty = newItemMap.get(prodId) || 0;
          if (newQty < returnedQty - 0.0001) {
            throw new Error(
              `Cannot reduce or remove product ID ${prodId}. A return bill of ${returnedQty} units is already recorded against it.`
            );
          }
        }
      }

      // If this bill itself is a return bill, validate against its original bill
      if (currentBill.original_bill_id) {
        const { data: origBill } = await supabase
          .from('bills')
          .select('id, bill_items(*, products(name, size))')
          .eq('id', currentBill.original_bill_id)
          .single();

        if (origBill) {
          const origItemMap = new Map<number, any>(
            (origBill.bill_items ?? []).map((bi: any) => [bi.product_id, bi])
          );

          // Get other returns for this original bill (excluding this current bill)
          const { data: otherReturns } = await supabase
            .from('bills')
            .select('id, bill_items(product_id, quantity)')
            .eq('original_bill_id', currentBill.original_bill_id)
            .neq('id', id);

          const otherReturnedMap = new Map<number, number>();
          for (const ret of otherReturns ?? []) {
            for (const bi of (ret.bill_items as any[]) ?? []) {
              const prev = otherReturnedMap.get(bi.product_id) || 0;
              otherReturnedMap.set(bi.product_id, prev + Number(bi.quantity));
            }
          }

          for (const item of newItems) {
            const origItem = origItemMap.get(item.product_id);
            if (!origItem) {
              throw new Error(
                `Product ID ${item.product_id} was not in original bill #${currentBill.original_bill_id}.`
              );
            }
            const otherRet = otherReturnedMap.get(item.product_id) || 0;
            const availableToReturn = Number(origItem.quantity) - otherRet;
            if (item.quantity > availableToReturn + 0.0001) {
              throw new Error(
                `Cannot return ${item.quantity} units. Maximum returnable is ${availableToReturn}.`
              );
            }
          }
        }
      }

      // Gather all product IDs involved (old and new items)
      const allProductIds = Array.from(
        new Set([
          ...(currentBill.bill_items ?? []).map((i: any) => Number(i.product_id)),
          ...newItems.map((i) => Number(i.product_id)),
        ])
      );

      const { data: products, error: prodErr } = await supabase
        .from('products')
        .select('id, quantity, name')
        .in('id', allProductIds);

      if (prodErr) throw prodErr;

      const productMap = new Map<number, { quantity: number; name: string }>(
        (products ?? []).map((p: any) => [
          p.id,
          { quantity: Number(p.quantity), name: p.name },
        ])
      );

      // Verify all new products exist
      for (const item of newItems) {
        if (!productMap.has(item.product_id)) {
          throw new Error(`Product ID ${item.product_id} not found.`);
        }
      }

      // Compute stock deltas:
      const oldQtyMap = new Map<number, number>();
      for (const bi of currentBill.bill_items ?? []) {
        oldQtyMap.set(Number(bi.product_id), (oldQtyMap.get(Number(bi.product_id)) || 0) + Number(bi.quantity));
      }

      const newQtyMap = new Map<number, number>();
      for (const ni of newItems) {
        newQtyMap.set(Number(ni.product_id), (newQtyMap.get(Number(ni.product_id)) || 0) + Number(ni.quantity));
      }

      const stockUpdates: { id: number; newQuantity: number }[] = [];

      for (const prodId of allProductIds) {
        const prod = productMap.get(prodId);
        if (!prod) continue;
        const oldQ = oldQtyMap.get(prodId) || 0;
        const newQ = newQtyMap.get(prodId) || 0;

        let delta = 0;
        if (isStockIn) {
          delta = newQ - oldQ;
        } else {
          delta = oldQ - newQ;
        }

        const calculatedQuantity = prod.quantity + delta;

        if (delta !== 0) {
          stockUpdates.push({ id: prodId, newQuantity: calculatedQuantity });
        }
      }

      // Calculate totals
      const itemsWithSubtotal = newItems.map((item) => ({
        ...item,
        sub_total: item.quantity * item.price,
      }));

      const totalAmount = itemsWithSubtotal.reduce((acc, i) => acc + i.sub_total, 0);
      const roundOff = data.round_off !== undefined ? data.round_off : Number(currentBill.round_off ?? 0);
      const netAmount = this.computeNetAmount(totalAmount, discounts, {
        ...currentBill,
        round_off: roundOff,
      });

      // Apply product stock updates
      for (const update of stockUpdates) {
        let { error: updErr } = await supabase
          .from('products')
          .update({ quantity: update.newQuantity })
          .eq('id', update.id);
        if (updErr?.code === '23514' && update.newQuantity < 0) {
          const retry = await supabase
            .from('products')
            .update({ quantity: 0 })
            .eq('id', update.id);
          updErr = retry.error;
        }
        if (updErr) throw updErr;
      }

      // Delete existing bill_items
      const { error: delErr } = await supabase
        .from('bill_items')
        .delete()
        .eq('bill_id', id);

      if (delErr) throw delErr;

      // Insert new bill_items
      const billItemsPayload = itemsWithSubtotal.map((item) => ({
        bill_id: id,
        product_id: item.product_id,
        quantity: item.quantity,
        price: item.price,
        sub_total: item.sub_total,
      }));

      const { error: insertItemsErr } = await supabase
        .from('bill_items')
        .insert(billItemsPayload);

      if (insertItemsErr) throw insertItemsErr;

      // Update bill header
      const billUpdatePayload: any = {
        party_id: partyId,
        bill_date: billDate,
        note: note,
        discounts: discounts,
        total_amount: totalAmount,
        net_amount: netAmount,
        round_off: roundOff,
      };
      let { error: billUpdateErr } = await supabase
        .from('bills')
        .update(billUpdatePayload)
        .eq('id', id);

      if (billUpdateErr && billUpdateErr.message?.includes('round_off')) {
        delete billUpdatePayload.round_off;
        const retry = await supabase
          .from('bills')
          .update(billUpdatePayload)
          .eq('id', id);
        billUpdateErr = retry.error;
      }

      if (billUpdateErr) throw billUpdateErr;

    } else {
      // Items not provided, just update metadata & discounts
      const totalAmount = Number(currentBill.total_amount);
      const roundOff = data.round_off !== undefined ? data.round_off : Number(currentBill.round_off ?? 0);
      const netAmount = this.computeNetAmount(totalAmount, discounts, {
        ...currentBill,
        round_off: roundOff,
      });

      const billUpdatePayload: any = {
        party_id: partyId,
        bill_date: billDate,
        note: note,
        discounts: discounts,
        net_amount: netAmount,
        round_off: roundOff,
      };
      let { error: billUpdateErr } = await supabase
        .from('bills')
        .update(billUpdatePayload)
        .eq('id', id);

      if (billUpdateErr && billUpdateErr.message?.includes('round_off')) {
        delete billUpdatePayload.round_off;
        const retry = await supabase
          .from('bills')
          .update(billUpdatePayload)
          .eq('id', id);
        billUpdateErr = retry.error;
      }

      if (billUpdateErr) throw billUpdateErr;
    }

    return this.getBillById(id);
  }

  // -------------------------------------------------------------------------
  // List bills with optional filters
  // -------------------------------------------------------------------------
  async getBills(filters: GetBillsQuery) {
    let query = this.fastify.supabase
      .from('bills')
      .select(
        `*, parties(*), bill_items(*, products(*))`
      )
      .eq('company_id', filters.company_id)
      .order('bill_date', { ascending: false })
      .order('id', { ascending: false });

    if (filters?.type) {
      query = query.eq('type', filters.type);
    }
    const partyFilter = filters?.party_id ?? filters?.entity_id;
    if (partyFilter) {
      query = query.eq('party_id', partyFilter);
    }
    if (filters?.startDate) {
      query = query.gte('bill_date', filters.startDate);
    }
    if (filters?.endDate) {
      query = query.lte('bill_date', filters.endDate);
    }
    if (filters?.limit !== undefined) {
      const offset = filters.offset ?? 0;
      query = query.range(offset, offset + filters.limit - 1);
    }

    const { data, error } = await query;
    if (error) throw error;

    const rows = data ?? [];
    if (rows.length === 0) {
      return [];
    }

    const billIds = rows.map((b: any) => b.id);

    // Fetch return totals only for the returned bills
    const { data: allReturns } = await this.fastify.supabase
      .from('bills')
      .select('id, original_bill_id, net_amount')
      .eq('company_id', filters.company_id)
      .in('original_bill_id', billIds);

    const returnsByOrigId = new Map<number, { total: number; count: number }>();
    for (const ret of allReturns ?? []) {
      if (ret.original_bill_id) {
        const curr = returnsByOrigId.get(ret.original_bill_id) || { total: 0, count: 0 };
        curr.total += Number(ret.net_amount);
        curr.count += 1;
        returnsByOrigId.set(ret.original_bill_id, curr);
      }
    }

    const enrichedBills = rows.map((b: any) => {
      const retInfo = returnsByOrigId.get(b.id) || { total: 0, count: 0 };
      const adjusted = Math.max(0, Number(b.net_amount) - retInfo.total);
      return {
        ...b,
        total_returned: retInfo.total,
        return_count: retInfo.count,
        adjusted_net_amount: adjusted,
      };
    });

    return enrichedBills;
  }

  // -------------------------------------------------------------------------
  // Get single bill with items + payments + outstanding
  // -------------------------------------------------------------------------
  async getBillById(id: number) {
    const { supabase } = this.fastify;

    const { data: bill, error: billError } = await supabase
      .from('bills')
      .select(
        `*, parties(*), bill_items(*, products(*)), payments(*)`
      )
      .eq('id', id)
      .single();

    if (billError || !bill) throw new Error(`Bill #${id} not found.`);

    // Query all return bills linked to this bill (same company guaranteed via FK)
    const { data: returnBills, error: retError } = await supabase
      .from('bills')
      .select('id, bill_date, type, total_amount, discounts, net_amount, note, company_bill_no, is_gst_bill, cgst_percent, sgst_percent, invoice_number, freight_charges, bill_items(*, products(*))')
      .eq('original_bill_id', id)
      .order('bill_date', { ascending: false });

    if (retError) throw retError;

    // Calculate cumulative returned quantity per product
    const returnedQtyMap = new Map<number, number>();
    const totalReturned = (returnBills ?? []).reduce(
      (acc: number, rb: any) => {
        for (const bi of rb.bill_items ?? []) {
          const prev = returnedQtyMap.get(bi.product_id) || 0;
          returnedQtyMap.set(bi.product_id, prev + Number(bi.quantity));
        }
        return acc + Number(rb.net_amount);
      },
      0
    );

    // Annotate original bill items with returned and returnable quantities
    const annotatedItems = (bill.bill_items ?? []).map((item: any) => {
      const returnedQty = returnedQtyMap.get(item.product_id) || 0;
      const returnableQty = Math.max(0, Number(item.quantity) - returnedQty);
      return {
        ...item,
        returned_quantity: returnedQty,
        returnable_quantity: returnableQty,
      };
    });

    const totalPaid = (bill.payments ?? []).reduce(
      (acc: number, p: any) => acc + Number(p.amount),
      0
    );

    const adjustedNetAmount = Math.max(0, Number(bill.net_amount) - totalReturned);
    const outstanding = Math.max(0, adjustedNetAmount - totalPaid);

    return {
      ...bill,
      bill_items: annotatedItems,
      return_bills: returnBills ?? [],
      total_returned: totalReturned,
      adjusted_net_amount: adjustedNetAmount,
      total_paid: totalPaid,
      outstanding,
    };
  }

  // -------------------------------------------------------------------------
  // Record a payment against a bill
  // -------------------------------------------------------------------------
  async createPayment(data: CreatePaymentInput) {
    const { supabase } = this.fastify;
    const partyId = data.party_id ?? data.entity_id;

    // Fetch bill — ensure it belongs to the correct company
    const { data: bill, error: billError } = await supabase
      .from('bills')
      .select('id, net_amount, party_id, company_id')
      .eq('id', data.bill_id)
      .eq('company_id', data.company_id)
      .single();

    if (billError || !bill) {
      throw new Error(`Bill #${data.bill_id} not found for company '${data.company_id}'.`);
    }

    // Sum existing payments
    const { data: existingPayments, error: payError } = await supabase
      .from('payments')
      .select('amount')
      .eq('bill_id', data.bill_id);

    if (payError) throw payError;

    // Query return bills to calculate adjusted net amount
    const { data: returnBills } = await supabase
      .from('bills')
      .select('net_amount')
      .eq('original_bill_id', data.bill_id);

    const totalReturned = (returnBills ?? []).reduce(
      (acc: number, rb: any) => acc + Number(rb.net_amount),
      0
    );

    const alreadyPaid = (existingPayments ?? []).reduce(
      (acc: number, p: any) => acc + Number(p.amount),
      0
    );
    const adjustedNetAmount = Math.max(0, Number(bill.net_amount) - totalReturned);
    const outstanding = Math.max(0, adjustedNetAmount - alreadyPaid);

    if (data.amount > outstanding + 0.001) {
      throw new Error(
        `Payment amount ₹${data.amount} exceeds outstanding balance ₹${outstanding.toFixed(2)} (Bill: ₹${Number(bill.net_amount).toFixed(2)}, Returns: ₹${totalReturned.toFixed(2)}).`
      );
    }

    const { data: payment, error: insertError } = await supabase
      .from('payments')
      .insert({
        company_id: data.company_id,
        bill_id: data.bill_id,
        party_id: partyId ?? bill.party_id,
        amount: data.amount,
        mode: data.mode,
        paid_at: data.paid_at ?? new Date().toISOString(),
        note: data.note ?? null,
      })
      .select()
      .single();

    if (insertError) throw insertError;
    return payment;
  }

  // -------------------------------------------------------------------------
  // Get outstanding balance for a specific party, scoped to a company
  // -------------------------------------------------------------------------
  async getOutstandingByParty(partyId: number, companyId: string) {
    const { supabase } = this.fastify;

    const { data: bills, error: billsError } = await supabase
      .from('bills')
      .select('id, type, net_amount')
      .eq('party_id', partyId)
      .eq('company_id', companyId);

    if (billsError) throw billsError;

    const billIds = (bills ?? []).map((b: any) => b.id);

    let totalPaid = 0;
    if (billIds.length > 0) {
      const { data: payments, error: payError } = await supabase
        .from('payments')
        .select('amount')
        .in('bill_id', billIds);

      if (payError) throw payError;
      totalPaid = (payments ?? []).reduce(
        (acc: number, p: any) => acc + Number(p.amount),
        0
      );
    }

    const totalBilled = (bills ?? []).reduce(
      (acc: number, b: any) => acc + Number(b.net_amount),
      0
    );

    return {
      party_id: partyId,
      total_billed: totalBilled,
      total_paid: totalPaid,
      outstanding: totalBilled - totalPaid,
    };
  }

  async getOutstandingByEntity(entityId: number, companyId: string) {
    return this.getOutstandingByParty(entityId, companyId);
  }

  // -------------------------------------------------------------------------
  // Create a standalone party transaction (payment / discount)
  // -------------------------------------------------------------------------
  async createPartyTransaction(data: CreatePartyTransactionInput) {
    const { supabase } = this.fastify;

    const payload: any = {
      company_id: data.company_id,
      party_id: data.party_id,
      type: data.type,
      amount: data.amount,
      transaction_date: data.transaction_date ?? new Date().toISOString(),
      note: data.note ?? null,
    };

    if (data.type === 'payment' || data.type === 'payment_send') {
      payload.payment_mode = data.payment_mode || 'cash';
    }

    let { data: txn, error } = await supabase
      .from('party_transactions')
      .insert(payload)
      .select()
      .single();

    // Fallback if payment_mode column does not exist yet in Supabase
    if (error && error.message?.includes('payment_mode')) {
      delete payload.payment_mode;
      const retry = await supabase
        .from('party_transactions')
        .insert(payload)
        .select()
        .single();
      txn = retry.data;
      error = retry.error;
    }

    if (error) throw error;
    return txn;
  }

  // -------------------------------------------------------------------------
  // Get party transactions for a party (for ledger display)
  // -------------------------------------------------------------------------
  async getPartyTransactions(query: GetPartyTransactionsQuery) {
    const { supabase } = this.fastify;

    let q = supabase
      .from('party_transactions')
      .select('*')
      .eq('company_id', query.company_id)
      .eq('party_id', query.party_id)
      .order('transaction_date', { ascending: false });

    if (query.endDate) {
      q = q.lte('transaction_date', query.endDate);
    }

    const { data, error } = await q;
    if (error) throw error;
    return data ?? [];
  }
}
