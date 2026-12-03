// SPDX-License-Identifier: Apache-2.0
// Public keys for AddSigner, role Relayer. Private keys stay on each relayer machine.
export const relayerPublicKeys = [
  { org: 'XX-DEMO-RELAY-UNI', orgId: '911764629133bc0b2f221573169be233d8e01b6ee6c84cb1f135a347bb218d59', vk: '1825f04adcf8ab79599af557639e96dced2dda62cd32c9dfd364e08edf7616fb' },
  { org: 'XX-DEMO-RELAY-BODY', orgId: 'cba48dc66acc46b345d50db1971945d2673a62c69362732920a34a9c305b8bc5', vk: '08c8e91835f4dd49f7ab55410e64e1cb88a5e81ed956b98f6aa35a209a37978f' },
  { org: 'XX-DEMO-RELAY-NGO', orgId: 'a069157e98d2e5eae29a9b205aeb5e44b0d87c40949a3551803f0173b076fd68', vk: '65fb81adf452ab4952d8dae1100a5c785f420ddf933a29e629159c743305a70b' },
] as const;
