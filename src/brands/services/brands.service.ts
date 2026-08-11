import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrandsRepository } from '../repositories/brands.repository';
import { CreateBrandDto, UpdateBrandDto } from '../dto/brand.dto';
import { SetBrandMerchantsDto } from '../dto/brand-merchants.dto';
import { Brand, BrandDocument } from '../schemas/brand.schema';
import {
  Merchant,
  MerchantDocument,
} from '../../merchants/schemas/merchant.schema';
import { TeamsRepository } from '../../teams/repositories/teams.repository';
import { UserRole } from '../../users/schemas/user.schema';
import {
  PaymentProvider,
  PAYMENT_PROVIDER_LABELS,
  normalizeProviderName,
} from '../../common/enums/payment-provider.enum';

@Injectable()
export class BrandsService {
  constructor(
    private brandsRepository: BrandsRepository,
    private teamsRepository: TeamsRepository,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
  ) {}

  /**
   * Provider codes that are globally turned OFF in the `merchants` collection
   * (the master switch, toggled by Billing). "Enabled unless explicitly
   * disabled" — a provider with no global doc is treated as enabled, so a
   * missing row can never silently break a working merchant. Names are
   * normalized to reconcile "authorize.net" ↔ "authorizenet".
   */
  private async getGloballyDisabledProviders(): Promise<Set<string>> {
    const disabled = await this.merchantModel
      .find({ isEnable: false })
      .select('name')
      .lean()
      .exec();
    return new Set(disabled.map((m) => normalizeProviderName(m.name)));
  }

  async create(
    createBrandDto: CreateBrandDto,
    brandLogo: string,
  ): Promise<BrandDocument> {
    return this.brandsRepository.create({ ...createBrandDto, brandLogo });
  }

  async findAll(
    brandName?: string,
    contactEmail?: string,
    country?: string,
    page = 1,
    limit = 10,
    authUser?: any,
  ) {
    const query: any = {};
    if (brandName) query.brandName = new RegExp(brandName, 'i');
    if (contactEmail) query.contactEmail = new RegExp(contactEmail, 'i');
    if (country) query.country = new RegExp(country, 'i');

    if (authUser) {
      if (authUser.role === UserRole.TEAMLEAD) {
        const team = await this.teamsRepository.findByTeamLead(authUser._id);
        const allowedBrands = team?.brands || [];
        query._id = { $in: allowedBrands };
      } else if (authUser.role === UserRole.USER) {
        const team = await this.teamsRepository.findByMember(authUser._id);
        const allowedBrands = team?.brands || [];
        query._id = { $in: allowedBrands };
      }
    }

    const skip = (page - 1) * limit;
    const { data, total } = await this.brandsRepository.findAll(
      query,
      skip,
      limit,
    );
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  async findOne(id: string, authUser?: any): Promise<BrandDocument> {
    const brand = await this.brandsRepository.findById(id);
    if (!brand) throw new NotFoundException('Brand not found');

    if (authUser) {
      let restrictAccess = false;
      let allowedBrands: any[] = [];

      if (authUser.role === UserRole.TEAMLEAD) {
        restrictAccess = true;
        const team = await this.teamsRepository.findByTeamLead(authUser._id);
        if (team && team.brands) allowedBrands = team.brands;
      } else if (authUser.role === UserRole.USER) {
        restrictAccess = true;
        const team = await this.teamsRepository.findByMember(authUser._id);
        if (team && team.brands) allowedBrands = team.brands;
      }

      if (restrictAccess) {
        const isAllowed = allowedBrands.some(
          (bId: any) => bId.toString() === (brand as any)._id.toString()
        );
        if (!isAllowed) {
          throw new NotFoundException('Brand not found');
        }
      }
    }

    return brand;
  }

  async update(
    id: string,
    updateBrandDto: UpdateBrandDto,
  ): Promise<BrandDocument> {
    const updated = await this.brandsRepository.update(id, updateBrandDto);
    if (!updated) throw new NotFoundException('Brand not found');
    return updated;
  }

  async remove(id: string): Promise<BrandDocument> {
    const deleted = await this.brandsRepository.softDelete(id);
    if (!deleted) throw new NotFoundException('Brand not found');
    return deleted;
  }

  // ─── Per-brand merchant enablement ────────────────────────────────────────

  /**
   * Merchants available to invoice creation for this brand. Unconfigured
   * (`enabledMerchants === null`) → all providers. Drives the create-invoice
   * dropdown. Order preserves configuration order (or enum order when "all").
   */
  async getBrandMerchants(brandId: string) {
    const brand = await this.brandsRepository.findById(brandId);
    if (!brand) throw new NotFoundException('Brand not found');

    const configured = brand.enabledMerchants !== null;
    const brandAllowed = configured
      ? (brand.enabledMerchants as PaymentProvider[])
      : Object.values(PaymentProvider);

    // Master gate: a globally-disabled merchant is off for every brand.
    const disabled = await this.getGloballyDisabledProviders();
    const providers = brandAllowed.filter(
      (p) => !disabled.has(normalizeProviderName(p)),
    );

    return {
      brandId,
      configured,
      merchants: providers.map((provider) => ({
        provider,
        label: PAYMENT_PROVIDER_LABELS[provider] ?? provider,
      })),
    };
  }

  /**
   * Paginated, searchable overview of every brand and the merchants active on
   * it (Billing/Admin management screen). Optional `search` matches brand name
   * (case-insensitive, partial); optional `provider` filters to brands where
   * that merchant is active — including unconfigured brands, which allow all.
   * A brand with `enabledMerchants === null` reports all providers as active.
   */
  async getBrandsWithMerchants(
    search?: string,
    provider?: PaymentProvider,
    page = 1,
    limit = 10,
  ) {
    const query: Record<string, any> = {};

    const term = search?.trim();
    if (term) {
      // Escape regex metacharacters so a name like "A+B" can't break the query.
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.brandName = new RegExp(escaped, 'i');
    }

    if (provider) {
      // Active for a brand when it explicitly lists the provider OR is
      // unconfigured (null = all merchants allowed).
      query.$or = [{ enabledMerchants: null }, { enabledMerchants: provider }];
    }

    const skip = (page - 1) * limit;
    const [{ data, total }, disabled] = await Promise.all([
      this.brandsRepository.findMerchantsPage(query, skip, limit),
      this.getGloballyDisabledProviders(),
    ]);
    const totalPages = Math.ceil(total / limit);

    return {
      data: data.map((brand) => {
        const configured = brand.enabledMerchants !== null;
        const brandAllowed = configured
          ? (brand.enabledMerchants as PaymentProvider[])
          : Object.values(PaymentProvider);
        // Master gate: drop globally-disabled merchants.
        const providers = brandAllowed.filter(
          (p) => !disabled.has(normalizeProviderName(p)),
        );
        return {
          brandId: brand._id.toString(),
          brandName: brand.brandName,
          brandLogo: brand.brandLogo ?? null,
          configured,
          merchants: providers.map((p) => ({
            provider: p,
            label: PAYMENT_PROVIDER_LABELS[p] ?? p,
          })),
        };
      }),
      totalDocuments: total,
      totalPages,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  /**
   * Sets the brand's enabled merchants (Billing/Admin). Values are validated as
   * PaymentProvider by the DTO; dedup is enforced there too.
   */
  async setBrandMerchants(brandId: string, dto: SetBrandMerchantsDto) {
    const updated = await this.brandsRepository.update(brandId, {
      enabledMerchants: dto.enabledMerchants,
    } as Partial<Brand>);
    if (!updated) throw new NotFoundException('Brand not found');
    return this.getBrandMerchants(brandId);
  }
}
