// Binärformat eines Fahrer-Zustands (57 Byte). Muss zum Modul __m_net in public/index.html passen.
export const SNAP = 57;
export const MODES = ['ground', 'air', 'grind', 'crash', 'getup', 'lift'];
export const GRABS = ['mute', 'safety', 'tail', 'nose', 'japan', 'truck', 'blunt', 'critical', 'indy', 'melon', 'method', 'stalefish', 'roastbeef', 'tindy', 'crail', 'taipan', 'stiffy', 'canadian', 'lien', 'sad', 'watermelon', 'onetwo', 'squirrel', 'powermethod', 'suitcase', 'pickpocket', 'stalemethod', 'tailfish', 'nuclear', 'abgrab', 'rocket', 'crossrocket', 'cannonball', 'seatbelt', 'perfect', 'dracula', 'slob', 'japanair', 'china', 'koreanbacon', 'gorilla', 'mindy', 'truckb', 'drunkdriver', 'chicken', 'swiss', 'beefcurtains', 'beefcarpaccio', 'mulekick', 'tuckknee', 'highmute', 'octo', 'venom', 'genie', 'kang', 'doublesafety', 'insidesafety', 'luikang', 'hutony', 'doublejapan', 'stalejapan', 'seatbelts', 'imperial', 'leadingtail', 'doubletail', 'toxic', 'illegal', 'rockets', 'crossnose', 'bowarrow', 'doubleblunt', 'highcritical', 'spreadeagle', 'daffy', 'twister', 'ironcross', 'kosak', 'backscratcher', 'zudnik', 'screamin', 'mulekicks'];
export const STYLES = ['50-50', 'Switch 50-50', 'Frontside Boardslide', 'Backside Boardslide', 'Lipslide', 'Boardslide'];

// nur was der Server zum Prüfen braucht
export function decode(b, o = 0) {
  const mb = b[o + 28];
  return {
    t: b.readUInt32LE(o), x: b.readFloatLE(o + 4), y: b.readFloatLE(o + 8), z: b.readFloatLE(o + 12),
    vx: b.readInt16LE(o + 16) / 200, vy: b.readInt16LE(o + 18) / 200, vz: b.readInt16LE(o + 20) / 200,
    yaw: b.readInt16LE(o + 22) / 10000, flip: b.readInt16LE(o + 24) / 10000,
    away: !!(b[o + 26] & 16), sw: !!(b[o + 26] & 2), micro: !!(b[o + 26] & 1), press: !!(b[o + 26] & 32), tp: b[o + 27],
    mode: MODES[mb & 63] || 'ground', grab: GRABS[b[o + 29] - 1] || null, style: STYLES[b[o + 30]] || '50-50',
  };
}
