import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LeadsRepository } from './repositories/leads.repository';

@Injectable()
export class LeadsCron {
  private readonly logger = new Logger(LeadsCron.name);

  constructor(private readonly leadsRepository: LeadsRepository) {}

  @Cron('0 10 * * *')
  async handleOverdueAssignedLeads(): Promise<void> {
    const count = await this.leadsRepository.markOverdueAssigned();
    if (count > 0) {
      this.logger.log(`Marked ${count} assigned lead(s) as overdue`);
    }
  }
}
