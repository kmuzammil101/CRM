import { Test, TestingModule } from '@nestjs/testing';
import { ClientsController } from './clients.controller';
import { ClientsService } from '../services/clients.service';

describe('ClientsController', () => {
  let controller: ClientsController;
  let service: ClientsService;

  const mockClientsService = {
    findAll: jest.fn().mockImplementation((firstName, lastName, email, brandId, page, limit) => {
      return {
        data: [
          {
            _id: 'client1',
            firstName: 'John',
            lastName: 'Doe',
            email: 'john.doe@example.com',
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
      controllers: [ClientsController],
      providers: [
        {
          provide: ClientsService,
          useValue: mockClientsService,
        },
      ],
    }).compile();

    controller = module.get<ClientsController>(ClientsController);
    service = module.get<ClientsService>(ClientsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getByBrandId', () => {
    it('should call clientsService.findAll with the brandId param', async () => {
      const brandId = '664f1a2b3c4d5e6f7a8b9c0d';
      const result = await controller.getByBrandId(brandId, undefined, undefined, undefined, 1, 10);

      expect(service.findAll).toHaveBeenCalledWith(
        undefined,
        undefined,
        undefined,
        brandId,
        1,
        10,
        undefined,
      );
      expect(result.data[0].brandId).toBe(brandId);
    });
  });
});
