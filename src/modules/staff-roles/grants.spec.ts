import { validateGrants } from './grants';

describe('validateGrants', () => {
  const ceiling = { users: 'manage', esims: 'view', settings: 'none' } as const;

  it('keeps grants within the ceiling; manage implies view; empty grants are dropped', () => {
    expect(validateGrants([
      { module: 'users', canView: false, canManage: true },
      { module: 'esims', canView: true, canManage: false },
      { module: 'settings', canView: false, canManage: false },
    ], ceiling)).toEqual([{ module: 'users', canView: true, canManage: true }, { module: 'esims', canView: true, canManage: false }]);
  });

  it('rejects above the ceiling, unknown, duplicated or forbidden modules with every problem listed', () => {
    try {
      validateGrants([
        { module: 'esims', canView: true, canManage: true }, { module: 'nope', canView: true, canManage: false },
        { module: 'users', canView: true, canManage: false }, { module: 'users', canView: true, canManage: false },
        { module: 'team', canView: true, canManage: false },
      ], ceiling, ['team']);
      throw new Error('expected a rejection');
    } catch (err) {
      expect(err).toMatchObject({ code: 'GRANT_ABOVE_ENVELOPE', httpStatus: 400 });
      expect((err as { details: string[] }).details).toHaveLength(4);
    }
  });
});
