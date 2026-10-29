// Admin/staff see the markup; resellers and assistants never see any markup, their own included (A-MKUP, D81).
type ProfileRow = {
  id: number; companyName: string; contactName: string | null; contactEmail: string | null; contactPhone: string | null;
  countryIso2: string | null; billingAddress: string | null; taxId: string | null; status: string; notes: string | null;
  markupPercent: { toFixed(dp: number): string }; createdAt: Date;
  owner: { id: number; username: string; email: string; fullName: string | null; status: string } | null;
};

export function presentResellerForTenant(r: ProfileRow) {
  return { ...presentOwnProfile(r), markupPercent: r.markupPercent.toFixed(2), notes: r.notes, createdAt: r.createdAt.toISOString() };
}

export function presentOwnProfile(r: ProfileRow) {
  return {
    id: r.id, companyName: r.companyName, contactName: r.contactName, contactEmail: r.contactEmail, contactPhone: r.contactPhone,
    countryIso2: r.countryIso2, billingAddress: r.billingAddress, taxId: r.taxId, status: r.status,
    owner: r.owner ? { id: r.owner.id, username: r.owner.username, email: r.owner.email, fullName: r.owner.fullName, status: r.owner.status } : null,
  };
}
