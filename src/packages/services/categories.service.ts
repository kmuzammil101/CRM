import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CategoriesRepository } from '../repositories/categories.repository';
import {
  CreateCategoryDto,
  QueryCategoriesDto,
  UpdateCategoryDto,
} from '../dto/category.dto';

@Injectable()
export class CategoriesService {
  constructor(private readonly categoriesRepo: CategoriesRepository) {}

  /** Create a new category. Rejects if the name already exists (case-insensitive). */
  async create(dto: CreateCategoryDto) {
    const existing = await this.categoriesRepo.findByName(dto.name);
    if (existing) {
      throw new ConflictException(
        `Category "${dto.name}" already exists.`,
      );
    }
    return this.categoriesRepo.create(dto.name);
  }

  /** List all active categories with their package counts. */
  async findAll(query: QueryCategoriesDto) {
    return this.categoriesRepo.findAllWithCounts(query.search);
  }

  /** Get a single category by ID. */
  async findOne(id: string) {
    const category = await this.categoriesRepo.findByIdActive(id);
    if (!category) {
      throw new NotFoundException('Category not found.');
    }
    return category;
  }

  /** Update category name. Rejects if the new name collides with another category. */
  async update(id: string, dto: UpdateCategoryDto) {
    const category = await this.categoriesRepo.findByIdActive(id);
    if (!category) {
      throw new NotFoundException('Category not found.');
    }

    // Check for duplicate name (excluding the current category)
    const duplicate = await this.categoriesRepo.findByName(dto.name);
    if (duplicate && duplicate._id.toString() !== id) {
      throw new ConflictException(
        `Category "${dto.name}" already exists.`,
      );
    }

    return this.categoriesRepo.update(id, dto.name);
  }

  /** Soft-delete a category. Blocks deletion if it still has active packages. */
  async remove(id: string) {
    const category = await this.categoriesRepo.findByIdActive(id);
    if (!category) {
      throw new NotFoundException('Category not found.');
    }

    const packageCount = await this.categoriesRepo.countPackages(id);
    if (packageCount > 0) {
      throw new ConflictException(
        `Cannot delete category — it still has ${packageCount} active package(s). Remove them first.`,
      );
    }

    return this.categoriesRepo.softDelete(id);
  }
}
