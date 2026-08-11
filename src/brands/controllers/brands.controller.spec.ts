import { Test, TestingModule } from '@nestjs/testing';
import { BrandsController } from './brands.controller';
import { BrandsService } from '../services/brands.service';
import { ClientsService } from '../../clients/services/clients.service';

describe('BrandsController', () => {
  let controller: BrandsController;
  let clientsService: ClientsService;

  const mockBrandsService = {};
  const mockClientsService = {
    findAll: jest.fn().mockImplementation((firstName, lastName, email, brandId, page, limit) => {
      return {
        data: [
          {
            _id: 'client1',
            firstName: 'Jane',
            lastName: 'Smith',
            email: 'jane.smith@example.com',
            brandId,
          },
        ],
        totalDocuments: 1,
        totalPages: 1,
        previousPage: null,
        nextPage: null,
      };
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BrandsController],
      providers: [
        {
          provide: BrandsService,
          useValue: mockBrandsService,
        },
        {
          provide: ClientsService,
          useValue: mockClientsService,
        },
      ],
    }).compile();

    controller = module.get<BrandsController>(BrandsController);
    clientsService = module.get<ClientsService>(ClientsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getClients', () => {
    it('should call clientsService.findAll with nested brandId param', async () => {
      const brandId = '664f1a2b3c4d5e6f7a8b9c0d';
      const result = await controller.getClients(brandId, undefined, undefined, undefined, 1, 10);

      expect(clientsService.findAll).toHaveBeenCalledWith(
        undefined,
        undefined,
        undefined,
        brandId,
        1,
        10,
      );
      expect(result.data[0].brandId).toBe(brandId);
    });
  });
});
