import { BrandsService } from './brands.service';

/**
 * The global `merchants` collection is a master switch: a merchant turned OFF
 * there must disappear from every brand's available merchants, on top of the
 * per-brand allow-list. Also verifies the "authorize.net" ↔ "authorizenet"
 * name normalization between the two systems.
 */
describe('BrandsService — global merchant master gate', () => {
  const build = (brand: any, disabledNames: string[]) => {
    const brandsRepository = { findById: jest.fn().mockResolvedValue(brand) };
    const merchantModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: async () => disabledNames.map((name) => ({ name })),
          }),
        }),
      }),
    };
    const service = new BrandsService(
      brandsRepository as any,
      {} as any,
      merchantModel as any,
    );
    return { service, brandsRepository, merchantModel };
  };

  const providers = (res: any) => res.merchants.map((m: any) => m.provider);

  it('drops a globally-disabled merchant from an unconfigured (all-allowed) brand', async () => {
    // Global collection stores "authorize.net"; must still match "authorizenet".
    const { service } = build({ enabledMerchants: null }, ['authorize.net']);

    const res = await service.getBrandMerchants('b1');

    expect(res.configured).toBe(false);
    expect(providers(res)).toEqual(['paypal', 'easypay']); // authorizenet gone
  });

  it('drops a globally-disabled merchant even if the brand explicitly allows it', async () => {
    const { service } = build(
      { enabledMerchants: ['paypal', 'authorizenet'] },
      ['authorizenet'],
    );

    const res = await service.getBrandMerchants('b1');

    expect(res.configured).toBe(true);
    expect(providers(res)).toEqual(['paypal']); // authorizenet gated off
  });

  it('keeps merchants that are not globally disabled', async () => {
    const { service } = build(
      { enabledMerchants: ['paypal', 'authorizenet'] },
      ['easypay'], // disabling one the brand does not use changes nothing
    );

    const res = await service.getBrandMerchants('b1');

    expect(providers(res)).toEqual(['paypal', 'authorizenet']);
  });
});
