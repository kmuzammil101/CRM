import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Brand, BrandSchema } from './schemas/brand.schema';
import { Merchant, MerchantSchema } from '../merchants/schemas/merchant.schema';
import { BrandsController } from './controllers/brands.controller';
import { BrandsService } from './services/brands.service';
import { BrandsRepository } from './repositories/brands.repository';
import { ClientsModule } from '../clients/clients.module';
import { TeamsModule } from '../teams/teams.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      // Read-only access to the global merchant on/off switch (master gate).
      { name: Merchant.name, schema: MerchantSchema },
    ]),
    ClientsModule,
    TeamsModule,
  ],
  controllers: [BrandsController],
  providers: [BrandsService, BrandsRepository],
})
export class BrandsModule {}
