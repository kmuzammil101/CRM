import { Injectable, NotFoundException } from '@nestjs/common';
import { MerchantsRepository } from '../repositories/merchants.repository';
import { CreateMerchantDto } from '../dto/create-merchant.dto';
import { MerchantDocument } from '../schemas/merchant.schema';

@Injectable()
export class MerchantsService {
  constructor(private readonly merchantsRepository: MerchantsRepository) {}

  async create(
    createMerchantDto: CreateMerchantDto,
  ): Promise<MerchantDocument> {
    return this.merchantsRepository.create(createMerchantDto);
  }

  async findAll(onlyEnabled = true): Promise<MerchantDocument[]> {
    const query = onlyEnabled ? { isEnable: true } : {};
    return this.merchantsRepository.findAll(query);
  }

  async toggleEnable(id: string): Promise<MerchantDocument> {
    const merchant = await this.merchantsRepository.findById(id);
    if (!merchant) {
      throw new NotFoundException('Merchant not found');
    }
    return this.merchantsRepository.update(id, {
      isEnable: !merchant.isEnable,
    });
  }
}
