import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Category, CategorySchema } from './schemas/category.schema';
import { Package, PackageSchema } from './schemas/package.schema';
import { CategoriesRepository } from './repositories/categories.repository';
import { PackagesRepository } from './repositories/packages.repository';
import { CategoriesService } from './services/categories.service';
import { PackagesService } from './services/packages.service';
import { CategoriesController } from './controllers/categories.controller';
import { PackagesController } from './controllers/packages.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Category.name, schema: CategorySchema },
      { name: Package.name, schema: PackageSchema },
    ]),
  ],
  controllers: [CategoriesController, PackagesController],
  providers: [
    CategoriesRepository,
    PackagesRepository,
    CategoriesService,
    PackagesService,
  ],
  exports: [CategoriesService, PackagesService],
})
export class PackagesModule {}
