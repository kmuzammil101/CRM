import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  UseGuards,
  Query,
  Req,
  Delete,
} from '@nestjs/common';
import { TeamsService } from '../services/teams.service';
import {
  CreateTeamDto,
  UpdateTeamDto,
  AddTeamMemberDto,
} from '../dto/team.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';

@Controller('teams')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TeamsController {
  constructor(private readonly teamsService: TeamsService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN)
  async create(@Body() createTeamDto: CreateTeamDto) {
    return this.teamsService.create(createTeamDto);
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD, UserRole.PPC)
  async findAll(
    @Req() req: any,
    @Query('teamName') teamName?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 10,
    @Query('withProgress') withProgress?: string,
  ) {
    return this.teamsService.findAll(
      teamName,
      +page,
      +limit,
      req.user,
      withProgress === 'true',
    );
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async findOne(@Req() req: any, @Param('id') id: string) {
    return this.teamsService.findOne(id, req.user);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async update(
    @Req() req: any,
    @Param('id') id: string,
    @Body() updateTeamDto: UpdateTeamDto,
  ) {
    return this.teamsService.update(id, updateTeamDto, req.user);
  }

  @Post(':id/members')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async addTeamMember(
    @Req() req: any,
    @Param('id') id: string,
    @Body() addTeamMemberDto: AddTeamMemberDto,
  ) {
    return this.teamsService.addTeamMember(id, addTeamMemberDto, req.user);
  }

  @Delete(':id/members/:userId')
  @Roles(UserRole.ADMIN, UserRole.SUB_ADMIN, UserRole.TEAMLEAD)
  async removeTeamMember(
    @Req() req: any,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    return this.teamsService.removeTeamMember(id, userId, req.user);
  }
}
