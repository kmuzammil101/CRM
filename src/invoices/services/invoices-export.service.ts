import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as ExcelJS from 'exceljs';
import { Invoice, InvoiceDocument } from '../schemas/invoice.schema';

/** A payment-history entry kind, normalised. Legacy entries have no `kind`. */
type EntryKind = 'payment' | 'refund' | 'chargeback';

const KIND_LABEL: Record<EntryKind, string> = {
  payment: 'Payment',
  refund: 'Refund',
  chargeback: 'Chargeback',
};

interface ExportRow {
  invoiceNumber: string;
  type: string;
  clientName: string;
  clientEmail: string;
  brand: string;
  createdBy: string;
  status: string;
  dateOfIssue: Date | null;
  dueDate: Date | null;
  currency: string;
  invoiceTotal: number;
  amountInPeriod: number;
  amountInPeriodUsd: number;
  totalPaidToDate: number;
  remaining: number;
  paymentDates: string;
  providers: string;
  transactionIds: string;
}

@Injectable()
export class InvoicesExportService {
  constructor(
    @InjectModel(Invoice.name)
    private readonly invoiceModel: Model<InvoiceDocument>,
  ) {}

  /**
   * Resolves the reporting window. Both omitted → the current calendar month.
   * `to` is inclusive: expanded to 23:59:59.999 of that day.
   */
  private resolveRange(from?: string, to?: string): { start: Date; end: Date } {
    const now = new Date();
    const start = from
      ? new Date(`${from.slice(0, 10)}T00:00:00.000Z`)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = to
      ? new Date(`${to.slice(0, 10)}T23:59:59.999Z`)
      : new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
        );
    return { start, end };
  }

  /**
   * Builds the export rows: one row per invoice PER entry type, counting only
   * paymentHistory entries dated inside the window. Invoices with no
   * paymentHistory (legacy) are excluded — they carry no date to attribute.
   */
  async buildRows(from?: string, to?: string) {
    const { start, end } = this.resolveRange(from, to);

    const invoices = await this.invoiceModel
      .find({
        isDeleted: false,
        paymentHistory: {
          $elemMatch: { createdAt: { $gte: start, $lte: end } },
        },
      })
      .populate('clientId', 'firstName lastName email')
      .populate('brandId', 'brandName')
      .populate('createdBy', 'name email')
      .sort({ dateOfIssue: 1, invoiceNumber: 1 })
      .lean()
      .exec();

    const rows: ExportRow[] = [];

    for (const inv of invoices as any[]) {
      const inRange = (inv.paymentHistory ?? []).filter((p: any) => {
        const at = p?.createdAt ? new Date(p.createdAt) : null;
        return at && at >= start && at <= end;
      });
      if (!inRange.length) continue;

      // Group the in-range entries by kind so refunds/chargebacks get their own rows.
      const byKind = new Map<EntryKind, any[]>();
      for (const p of inRange) {
        const kind: EntryKind =
          p.kind === 'refund' || p.kind === 'chargeback' ? p.kind : 'payment';
        if (!byKind.has(kind)) byKind.set(kind, []);
        byKind.get(kind)!.push(p);
      }

      const client = inv.clientId ?? {};
      const brand = inv.brandId ?? {};
      const creator = inv.createdBy ?? {};
      const totalAmount = inv.totalAmount ?? 0;
      const amountPaid = inv.amountPaid ?? 0;

      for (const kind of ['payment', 'refund', 'chargeback'] as EntryKind[]) {
        const entries = byKind.get(kind);
        if (!entries?.length) continue;

        const amount = entries.reduce((s, p) => s + (p.amount ?? 0), 0);
        const amountUsd = entries.reduce(
          (s, p) => s + (p.amountUsd ?? p.amount ?? 0),
          0,
        );

        rows.push({
          invoiceNumber: inv.invoiceNumber ?? '',
          type: KIND_LABEL[kind],
          clientName:
            [client.firstName, client.lastName].filter(Boolean).join(' ') || '',
          clientEmail: client.email ?? '',
          brand: brand.brandName ?? '',
          createdBy: creator.name ?? '',
          status: inv.status ?? '',
          dateOfIssue: inv.dateOfIssue ? new Date(inv.dateOfIssue) : null,
          dueDate: inv.dueDate ? new Date(inv.dueDate) : null,
          currency: inv.currency ?? 'USD',
          invoiceTotal: totalAmount,
          amountInPeriod: this.round(amount),
          amountInPeriodUsd: this.round(amountUsd),
          totalPaidToDate: amountPaid,
          remaining: this.round(Math.max(totalAmount - amountPaid, 0)),
          paymentDates: entries
            .map((p: any) => this.fmtDate(p.createdAt))
            .join(', '),
          providers: Array.from(
            new Set(entries.map((p: any) => p.provider).filter(Boolean)),
          ).join(', '),
          transactionIds: entries
            .map((p: any) => p.transactionId)
            .filter(Boolean)
            .join(', '),
        });
      }
    }

    return { rows, start, end };
  }

  /** Generates the .xlsx workbook buffer for the given window. */
  async generateWorkbook(from?: string, to?: string) {
    const { rows, start, end } = await this.buildRows(from, to);

    const wb = new ExcelJS.Workbook();
    wb.created = new Date();
    const ws = wb.addWorksheet('Invoices');

    ws.columns = [
      { header: 'Invoice #', key: 'invoiceNumber', width: 14 },
      { header: 'Type', key: 'type', width: 12 },
      { header: 'Client Name', key: 'clientName', width: 24 },
      { header: 'Client Email', key: 'clientEmail', width: 28 },
      { header: 'Brand', key: 'brand', width: 22 },
      { header: 'Created By', key: 'createdBy', width: 20 },
      { header: 'Status', key: 'status', width: 16 },
      { header: 'Date of Issue', key: 'dateOfIssue', width: 14 },
      { header: 'Due Date', key: 'dueDate', width: 14 },
      { header: 'Currency', key: 'currency', width: 10 },
      { header: 'Invoice Total', key: 'invoiceTotal', width: 14 },
      { header: 'Amount in Period', key: 'amountInPeriod', width: 17 },
      { header: 'Amount in Period (USD)', key: 'amountInPeriodUsd', width: 21 },
      { header: 'Total Paid to Date', key: 'totalPaidToDate', width: 17 },
      { header: 'Remaining', key: 'remaining', width: 13 },
      { header: 'Payment Date(s)', key: 'paymentDates', width: 24 },
      { header: 'Provider(s)', key: 'providers', width: 18 },
      { header: 'Transaction ID(s)', key: 'transactionIds', width: 30 },
    ];

    // Title + period banner above the table.
    ws.spliceRows(1, 0, [], []);
    ws.getCell('A1').value = 'Invoices — Payments Received';
    ws.getCell('A1').font = { bold: true, size: 14 };
    ws.getCell('A2').value = `Period: ${this.fmtDate(start)} to ${this.fmtDate(end)}`;
    ws.getCell('A2').font = { italic: true, color: { argb: 'FF5C6B7E' } };

    const headerRow = ws.getRow(3);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF2F6FED' },
    };
    headerRow.alignment = { vertical: 'middle' };
    headerRow.height = 20;

    for (const r of rows) ws.addRow(r);

    // Formatting: dates and money.
    const money = '#,##0.00';
    for (const key of [
      'invoiceTotal',
      'amountInPeriod',
      'amountInPeriodUsd',
      'totalPaidToDate',
      'remaining',
    ]) {
      ws.getColumn(key).numFmt = money;
      ws.getColumn(key).alignment = { horizontal: 'right' };
    }
    ws.getColumn('dateOfIssue').numFmt = 'yyyy-mm-dd';
    ws.getColumn('dueDate').numFmt = 'yyyy-mm-dd';

    // Colour refund/chargeback rows so they read as deductions.
    ws.eachRow((row, i) => {
      if (i <= 3) return;
      const type = row.getCell('type').value;
      if (type === 'Refund' || type === 'Chargeback') {
        row.getCell('type').font = { color: { argb: 'FFDB3A3F' }, bold: true };
        row.getCell('amountInPeriod').font = { color: { argb: 'FFDB3A3F' } };
        row.getCell('amountInPeriodUsd').font = { color: { argb: 'FFDB3A3F' } };
      }
    });

    // Totals: gross payments, refunds, chargebacks, net (USD).
    const sumUsd = (t: string) =>
      this.round(
        rows
          .filter((r) => r.type === t)
          .reduce((s, r) => s + r.amountInPeriodUsd, 0),
      );
    const gross = sumUsd('Payment');
    const refunds = sumUsd('Refund');
    const chargebacks = sumUsd('Chargeback');

    ws.addRow({});
    const label = (text: string, value: number, bold = false) => {
      const row = ws.addRow({});
      row.getCell('amountInPeriod').value = text;
      row.getCell('amountInPeriod').font = { bold: true };
      row.getCell('amountInPeriod').alignment = { horizontal: 'right' };
      row.getCell('amountInPeriodUsd').value = value;
      row.getCell('amountInPeriodUsd').numFmt = money;
      row.getCell('amountInPeriodUsd').font = { bold };
      return row;
    };
    label('Gross Payments (USD)', gross);
    label('Total Refunds (USD)', refunds);
    label('Total Chargebacks (USD)', chargebacks);
    const net = label('NET (USD)', this.round(gross + refunds + chargebacks), true);
    net.getCell('amountInPeriodUsd').font = { bold: true, size: 12 };

    ws.views = [{ state: 'frozen', ySplit: 3 }];
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: 18 } };

    const buffer = await wb.xlsx.writeBuffer();
    const filename = `invoices_${this.fmtDate(start)}_to_${this.fmtDate(end)}.xlsx`;
    return { buffer: Buffer.from(buffer), filename, rowCount: rows.length };
  }

  private round(n: number): number {
    return Math.round(n * 100) / 100;
  }

  private fmtDate(d: Date | string | null | undefined): string {
    if (!d) return '';
    return new Date(d).toISOString().slice(0, 10);
  }
}
