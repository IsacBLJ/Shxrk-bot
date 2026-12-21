// Small, self-contained 5×7 glyphs keep SVG charts readable on hosts without fonts.
const glyphs = {
  A:'0E11111F111111', B:'1E11111E11111E', C:'0E11101010110E', D:'1E11111111111E',
  E:'1F10101E10101F', F:'1F10101E101010', G:'0E11101711110F', H:'1111111F111111',
  I:'1F04040404041F', J:'0702020212120C', K:'11121418141211', L:'1010101010101F',
  M:'111B1515111111', N:'11191513111111', O:'0E11111111110E', P:'1E11111E101010',
  Q:'0E11111115120D', R:'1E11111E141211', S:'0F10100E01011E', T:'1F040404040404',
  U:'1111111111110E', V:'11111111110A04', W:'11111115151B11', X:'11110A040A1111',
  Y:'11110A04040404', Z:'1F01020408101F',
  '0':'0E11131519110E', '1':'040C040404040E', '2':'0E11010204081F',
  '3':'1E01010E01011E', '4':'02060A121F0202', '5':'1F10101E01011E',
  '6':'0E10101E11110E', '7':'1F010204080808', '8':'0E11110E11110E',
  '9':'0E11110F01010E', '$':'040F141E051E04', '.':'00000000000C0C',
  ':':'000C0C000C0C00', '-':'0000001F000000', '/':'01010204081010',
  '·':'00000004000000', ' ':'00000000000000',
};

export function chartText(x, y, value, anchor = 'start', fill = '#b7bdc8', size = 14) {
  const chars = [...String(value).toUpperCase()];
  const scale = size / 8;
  const width = Math.max(0, chars.length * 6 - 1) * scale;
  const left = x - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0);
  let path = '';
  chars.forEach((char, index) => {
    const glyph = glyphs[char] ?? glyphs[' '];
    for (let row = 0; row < 7; row++) {
      const bits = parseInt(glyph.slice(row * 2, row * 2 + 2), 16);
      for (let col = 0; col < 5; col++) if (bits & (1 << (4 - col))) {
        const px = left + (index * 6 + col) * scale, py = y - 7 * scale + row * scale;
        path += `M${px.toFixed(2)} ${py.toFixed(2)}h${scale}v${scale}h-${scale}z`;
      }
    }
  });
  return `<path fill="${fill}" d="${path}"/>`;
}
