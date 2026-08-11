import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { BudgetsRepository } from '../repositories/budgets.repository';
import {
  CreateBudgetDto,
  QueryBudgetsDto,
  UpdateBudgetDto,
  UpdateUsageDto,
} from '../dto/budget.dto';
import { BudgetDocument } from '../schemas/budget.schema';
import { UserRole } from '../../users/schemas/user.schema';

@Injectable()
export class BudgetsService {
  constructor(private readonly budgetsRepository: BudgetsRepository) {}

  async create(dto: CreateBudgetDto, adminId: string): Promise<BudgetDocument> {
    const existing = await this.budgetsRepository.findByBrandAndMonth(
      new Types.ObjectId(dto.brandId),
      dto.month,
    );
    if (existing) {
      throw new ConflictException(
        `A budget for this brand already exists for ${dto.month}. Update it instead.`,
      );
    }

    try {
      return await this.budgetsRepository.create({
        ...dto,
        brandId: new Types.ObjectId(dto.brandId),
        assignedBy: new Types.ObjectId(adminId),
        usedAmount: 0,
      });
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ConflictException(
          `A budget for this brand already exists for ${dto.month}.`,
        );
      }
      throw error;
    }
  }

  async getOverview(brandId?: string, year?: string) {
    const filter: Record<string, any> = {};
    if (brandId) filter.brandId = new Types.ObjectId(brandId);
    if (year) filter.month = { $regex: `^${year}-` };
    return this.budgetsRepository.getOverview(filter);
  }

  async findAll(dto: QueryBudgetsDto) {
    const { brandId, month, year, page = 1, limit = 10 } = dto;

    const filter: Record<string, any> = {};
    if (brandId) filter.brandId = new Types.ObjectId(brandId);
    if (month) filter.month = month;
    else if (year) filter.month = { $regex: `^${year}-` };

    const skip = (+page - 1) * +limit;
    const { data, total } = await this.budgetsRepository.findAll(filter, skip, +limit);

    // Compute remaining for each record
    const enriched = data.map((doc) => {
      const obj = doc.toObject() as any;
      obj.remaining = obj.assignedAmount - obj.usedAmount;
      obj.usagePercent = obj.assignedAmount > 0
        ? Math.round((obj.usedAmount / obj.assignedAmount) * 100)
        : 0;
      return obj;
    });

    const totalPages = Math.ceil(total / +limit);
    return {
      data: enriched,
      totalDocuments: total,
      totalPages,
      previousPage: +page > 1 ? +page - 1 : null,
      nextPage: +page < totalPages ? +page + 1 : null,
    };
  }

  async findOne(id: string): Promise<Record<string, any>> {
    const budget = await this.budgetsRepository.findById(id);
    if (!budget) throw new NotFoundException('Budget not found');
    const obj = budget.toObject() as any;
    obj.remaining = obj.assignedAmount - obj.usedAmount;
    obj.usagePercent = obj.assignedAmount > 0
      ? Math.round((obj.usedAmount / obj.assignedAmount) * 100)
      : 0;
    return obj;
  }

  async update(id: string, dto: UpdateBudgetDto): Promise<Record<string, any>> {
    const budget = await this.budgetsRepository.findById(id);
    if (!budget) throw new NotFoundException('Budget not found');

    if (dto.assignedAmount !== undefined && dto.assignedAmount < budget.usedAmount) {
      throw new BadRequestException(
        `Assigned amount cannot be less than already used amount ($${budget.usedAmount})`,
      );
    }

    const updated = await this.budgetsRepository.update(id, dto);
    if (!updated) throw new NotFoundException('Budget not found');

    const obj = updated.toObject() as any;
    obj.remaining = obj.assignedAmount - obj.usedAmount;
    obj.usagePercent = obj.assignedAmount > 0
      ? Math.round((obj.usedAmount / obj.assignedAmount) * 100)
      : 0;
    return obj;
  }

  async updateUsage(
    id: string,
    dto: UpdateUsageDto,
    user: { _id: string; role: UserRole },
  ): Promise<Record<string, any>> {
    const budget = await this.budgetsRepository.findById(id);
    if (!budget) throw new NotFoundException('Budget not found');

    if (dto.usedAmount > budget.assignedAmount) {
      throw new BadRequestException(
        `Used amount ($${dto.usedAmount}) cannot exceed assigned budget ($${budget.assignedAmount})`,
      );
    }

    const updated = await this.budgetsRepository.update(id, { usedAmount: dto.usedAmount });
    if (!updated) throw new NotFoundException('Budget not found');

    const obj = updated.toObject() as any;
    obj.remaining = obj.assignedAmount - obj.usedAmount;
    obj.usagePercent = obj.assignedAmount > 0
      ? Math.round((obj.usedAmount / obj.assignedAmount) * 100)
      : 0;
    return obj;
  }

  async remove(id: string): Promise<BudgetDocument> {
    const deleted = await this.budgetsRepository.softDelete(id);
    if (!deleted) throw new NotFoundException('Budget not found');
    return deleted;
  }
}
