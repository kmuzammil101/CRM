import { Injectable, NotFoundException } from '@nestjs/common';
import { PackagesRepository } from '../repositories/packages.repository';
import { CategoriesRepository } from '../repositories/categories.repository';
import {
  CreatePackageDto,
  QueryPackagesDto,
  UpdatePackageDto,
} from '../dto/package.dto';

@Injectable()
export class PackagesService {
  constructor(
    private readonly packagesRepo: PackagesRepository,
    private readonly categoriesRepo: CategoriesRepository,
  ) {}

  /** Create a new package. Validates that the referenced category exists. */
  async create(dto: CreatePackageDto) {
    const category = await this.categoriesRepo.findByIdActive(dto.categoryId);
    if (!category) {
      throw new NotFoundException(
        'Category not found. Please select a valid category.',
      );
    }

    return this.packagesRepo.create({
      packageName: dto.packageName,
      categoryId: category._id as any,
      items: dto.items.map((item) => ({
        name: item.name,
        description: item.description ?? '',
        rate: item.rate,
      })),
    });
  }

  /** Paginated list of packages with optional filters. */
  async findAll(query: QueryPackagesDto) {
    const page = Math.max(+(query.page ?? 1), 1);
    const limit = Math.max(+(query.limit ?? 10), 1);
    const skip = (page - 1) * limit;

    const { data, total } = await this.packagesRepo.findAll(
      { categoryId: query.categoryId, search: query.search },
      skip,
      limit,
    );

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      totalDocuments: total,
      totalPages,
      currentPage: page,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: page < totalPages ? page + 1 : null,
    };
  }

  /** Get a single package by ID. */
  async findOne(id: string) {
    const pkg = await this.packagesRepo.findByIdActive(id);
    if (!pkg) {
      throw new NotFoundException('Package not found.');
    }
    return pkg;
  }

  /** Update a package. If categoryId changes, validates the new category exists. */
  async update(id: string, dto: UpdatePackageDto) {
    // Verify the package exists
    const existing = await this.packagesRepo.findByIdActive(id);
    if (!existing) {
      throw new NotFoundException('Package not found.');
    }

    // If categoryId is being changed, validate the new category
    if (dto.categoryId) {
      const category = await this.categoriesRepo.findByIdActive(dto.categoryId);
      if (!category) {
        throw new NotFoundException(
          'Category not found. Please select a valid category.',
        );
      }
    }

    const updateData: Record<string, any> = {};
    if (dto.packageName !== undefined) updateData.packageName = dto.packageName;
    if (dto.categoryId !== undefined) updateData.categoryId = dto.categoryId;
    if (dto.items !== undefined)
      updateData.items = dto.items.map((item) => ({
        name: item.name,
        description: item.description ?? '',
        rate: item.rate,
      }));

    const updated = await this.packagesRepo.update(id, updateData);
    if (!updated) {
      throw new NotFoundException('Package not found.');
    }
    return updated;
  }

  /** Soft-delete a package. */
  async remove(id: string) {
    const deleted = await this.packagesRepo.softDelete(id);
    if (!deleted) {
      throw new NotFoundException('Package not found.');
    }
    return deleted;
  }
}
