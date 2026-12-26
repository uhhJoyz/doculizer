// The fonts bundled with Doculizer in fonts/, which Typst reads (--font-path)
// and editable Word files embed, so a design looks the same in its PDF and its
// Word file without anything installed on the computer. scripts/dependencies.ts
// downloads them, pinned by commit and SHA-256. Each is a static TrueType family
// under the SIL Open Font License with up to four faces (regular, bold, italic,
// bold italic) that Typst and Word both know by this family name; families Typst
// names differently from Word (Archivo Black, Barlow Condensed) are left out.
export type FontFace = "regular" | "bold" | "italic" | "bold_italic";
export type FontRole = "body" | "headings" | "title";
export interface BundledFont {
  family: string;
  category: "sans" | "serif" | "slab" | "display" | "mono" | "handwriting";
  roles: FontRole[];
  character: string;
  // Base URL of the pinned commit; file paths are relative to it.
  source: string;
  faces: Partial<Record<FontFace, [path: string, sha256: string]>>;
  license: [path: string, sha256: string];
}
const GOOGLE = "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl";
const GITHUB = "https://raw.githubusercontent.com";
// The faces of a family whose files are named <Stem>-Regular.ttf and so on.
const ribbi = (stem: string, dir: string, regular: string, bold?: string, italic?: string, boldItalic?: string): BundledFont["faces"] => ({
  regular: [`${dir}${stem}-Regular.ttf`, regular],
  ...bold ? { bold: [`${dir}${stem}-Bold.ttf`, bold] as [string, string] } : {},
  ...italic ? { italic: [`${dir}${stem}-Italic.ttf`, italic] as [string, string] } : {},
  ...boldItalic ? { bold_italic: [`${dir}${stem}-BoldItalic.ttf`, boldItalic] as [string, string] } : {},
});
export const BUNDLED_FONTS: BundledFont[] = [
  { family: "Noto Sans", category: "sans", roles: ["body", "headings", "title"], character: "Neutral and very legible, with the widest language coverage (Latin, Greek, Cyrillic). The safe default.",
    source: `${GITHUB}/notofonts/notofonts.github.io/1b7533d520de10deaac4179bd5c4735410868e2f/fonts`, license: ["LICENSE", "f2095b08bed08b23a6fe26112fcd679a2bee3f002eef077eb05d215ed1051bd8"],
    faces: ribbi("NotoSans", "NotoSans/unhinted/ttf/", "f3961a9cde016d41a4879aecda1474d3a36d6bf54fa0e4643de029cc2248b0e8", "87cb2d84472a7d66da659ee47b6cdb9552326e8c128245231f191b6ac72529d9", "678288f868807d4d64a6f3b51466871d117d915780381ce9d0ed4b3bcbd06d37", "3d367743f371f28671d2764e911a53d7c20ec9b6aa8791d059e7090389fc52a5") },
  { family: "Lato", category: "sans", roles: ["body", "headings", "title"], character: "Warm, friendly and polished. Brochures, newsletters, guides, everyday business.",
    source: `${GOOGLE}/lato`, license: ["OFL.txt", "74ba064d03f1f1c4a952da936c3eb71866c34404916734de3cae73b34357e59e"],
    faces: ribbi("Lato", "", "d636e4683231f931eda222d588e944d082bfd3bdba02f928bee461c0f185b251", "8a0aace75d33794eece4b28187bfc1df0bbd2888b5d8a56e01788c8d65d16be1", "e399c44efe1387100531d26c7e4800c5d12251b890d6654a3098c7c679cb1786", "62c1b7f0d2e74b45960154c3520efc337b553db0961bfdc950d5618334596cc8") },
  { family: "Fira Sans", category: "sans", roles: ["body", "headings"], character: "Clear, technical and slightly narrow. Reports, documentation, data-heavy pages.",
    source: `${GOOGLE}/firasans`, license: ["OFL.txt", "8f24842e9174beda18a556c2ae7d54f5dc444340c19a3a9ef77e23bca366adbd"],
    faces: ribbi("FiraSans", "", "c29556a2719bf613ef3d5e070e40d903a8965d9c081beca1375dc1e6e0f93c23", "a4d8e149ecdd4874a0726eb0af894488b3b31c423d6b0017c8f415ed1b795b45", "a4204f9a8029c1c55daa5385ac95936f74abea3e232770f1fb2862a19d1dfa13", "1b96c16db9819bcaa9d588068bb397bb6e977c4874965d3d50d789a1943757eb") },
  { family: "Poppins", category: "sans", roles: ["headings", "title", "body"], character: "Geometric and modern, with round letters. Bright, friendly headings; short body text.",
    source: `${GOOGLE}/poppins`, license: ["OFL.txt", "6be04893d770899a015649c7aa3b582f871b272f8747a92b78b17c3e5c8b2573"],
    faces: ribbi("Poppins", "", "7e65201e9b79159e2300267cc885e16c8dcef2424cdfa09a29bfb0980a94a7ba", "983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c", "4fa76ae75b40f926420514044722cb97f32186cafd3b38263cc34dad7174d46d", "3572ac8116a0ac7317d342262b29937bcbaf94d8f03f90df6fe666fa7e2fb43a") },
  { family: "Montserrat", category: "sans", roles: ["headings", "title"], character: "Wide, geometric and confident. Headings and titles with presence; pair with a quieter body face.",
    source: `${GITHUB}/JulietaUla/Montserrat/555facfb2a18c72c3c0380f0d9c0f060453a9058`, license: ["OFL.txt", "8b7141c03fa4f8d44e6345d5d4931709290f0f67875e452e95ac1fd3a027802e"],
    faces: ribbi("Montserrat", "fonts/ttf/", "3e8abe50c44c82e2242e97d1ec8c0d385c4890cdc50447bcdb8605c81a38cfb2", "bc6e854971cea46b463be6f9eef4d9cd52f51cfc1fc0dd90c9d3e6483dc0ec61", "b8fa0ea7f433669d94d27e66ea81cc627deb71861ed9d20f53d7afa1f33ba86a", "b4c121b337aaa977d711b6f397c5b9672d720af622555f1e3f9d3b87f2983665") },
  { family: "Atkinson Hyperlegible", category: "sans", roles: ["body", "headings"], character: "Made for low-vision readers: every letter distinct. Accessibility, health care, children, instructions.",
    source: `${GOOGLE}/atkinsonhyperlegible`, license: ["OFL.txt", "f32d22b3908fcad2c86a74000614ec22e6a7f66ea7e867e616026a27aebdc143"],
    faces: ribbi("AtkinsonHyperlegible", "", "7fb917c89019896d0b52ee84b7cbb3304c18cb90b19a62f5e32712bd23e97669", "5a3b0c8cc8ca545155150b4512a1fa248298df121c50d6557e651e61fbdab92f", "021beda4d3c6edfc78872e436d74009f9a1bcb294331908fe5747c61d3dcc514", "7a46f1b0ef2f64b61065c1a6b5a11fcb9b019b44062d88ba121a083cc39e86bf") },
  { family: "Source Serif 4", category: "serif", roles: ["body", "headings", "title"], character: "Sturdy contemporary book serif. Reports, proposals, long reading.",
    source: `${GITHUB}/adobe-fonts/source-serif/80d3f8894c09c937bebfa9011247d2e1c79fd6f4`, license: ["LICENSE.md", "c21d7293d87b6d7ab1d0229a2f55b77f33a7613a6a4e66f6693d68d7d8d09464"],
    faces: { regular: ["TTF/SourceSerif4-Regular.ttf", "e5a4ee6a3d87bb9024796be390c6771e2a0eb1883dae25effaf57ca01668e24b"], bold: ["TTF/SourceSerif4-Bold.ttf", "7cf4f4e1ad74f45058d5bc61716b82560442fbdcd9d3654d2dea96bf6c683d86"], italic: ["TTF/SourceSerif4-It.ttf", "9d2950a8f1da66e21502c35d646a1d2148e79f9ea43fd2158cf02f5232e7f430"], bold_italic: ["TTF/SourceSerif4-BoldIt.ttf", "7b215b37f8873f5579f3f8d2ded3ca7c588e2f435cd996605ebfc5befe2cd5eb"] } },
  { family: "Merriweather", category: "serif", roles: ["body", "headings"], character: "Robust serif with a large x-height that stays readable small. Dense text, newsletters, screens.",
    source: `${GITHUB}/SorkinType/Merriweather/4481226b336843648b5b2ee64f75737f262ded15`, license: ["OFL.txt", "a7ba785ad99b6eae0444ab89910e512d4af9865937fddbcb5c72c4f59f55d6ad"],
    faces: ribbi("Merriweather", "fonts/ttf/", "10ec10d1f7a9b5f0eb1a964e06348ce20587d478c661ea36728cce7b57f3de1c", "a2fa4f57946c62036f79d9e8b4b642515001d65af1e6a98afc0b94bf669e3f11", "1f73096441117e56bd867a437188e98bcf8ae7dcc7f676980da2ed2b6b51554d", "f9bf9c32fc1297711b7d309cee9c9ba10ebb00148f4ceda21760f4b1b7e3e8ef") },
  { family: "EB Garamond", category: "serif", roles: ["body", "title", "headings"], character: "Classic Renaissance Garamond. Literary, academic and formal documents, letters, invitations.",
    source: `${GITHUB}/octaviopardo/EBGaramond12/106a4a6d377987459ae5e68673a4570f13b957fb`, license: ["OFL.txt", "058611bd968817d532cedeab6acaa055e882d365a88523df00e7917ad7a0f704"],
    faces: ribbi("EBGaramond", "fonts/ttf/", "2028dc06d3c130b4761693481436a32a8e35ed500bf58c25c53de004106125b8", "0cfed122e51e3fd44ccedaef7637efed6d5bdc4ad89a6117d70241510309a186", "d4ad1d0a9390d26d6d3f176117a1d121441edb8c8632bfca52cfad084b9059cb", "3437cf76a720b01580218614e7f0ce9d66035a075c34a98394cec9a888cf38d6") },
  { family: "Lora", category: "serif", roles: ["body", "headings", "title"], character: "Contemporary calligraphic serif, warm with gentle contrast. Stories, essays, lifestyle, hospitality.",
    source: `${GITHUB}/cyrealtype/Lora-Cyrillic/2d53b449b60e185b39f671b44fded83e0910ad30`, license: ["OFL.txt", "1d9a970809ac804b582a6ce7f0ebc4e7fefcbfd7ff6299cad35ee656a21be716"],
    faces: ribbi("Lora", "fonts/ttf/", "c72a925082ba55885e7b4ead25d34a3c91fa44edda72a16a3a2983fc7fa7cef3", "32baf740eac1bf3f257904a6cf89e4e067ca1566b375bf22f743a26fc88b3791", "1985f2fa49d675c3d88ca6a0b9161be38f955bec7efb025d2a5b68bc03e471fe", "f448e41ab0bf529ec7bd4f8aef843eb4d33b5608c7ed0a53128ead588e6ea9e5") },
  { family: "IBM Plex Serif", category: "serif", roles: ["body", "headings"], character: "Engineered corporate serif. Technical and business documents; pairs with IBM Plex Mono.",
    source: `${GOOGLE}/ibmplexserif`, license: ["OFL.txt", "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da"],
    faces: ribbi("IBMPlexSerif", "", "e882efa9c41949a528ac2369079ec5ef050c1c996bbd0bacce3c3326d44cf80d", "534c02c295999dd86e770457ece1d43db0de9256dd98bf741426f63ae904209e", "4b75b38be4673527231f49c48818d090c913d5042dd5c747b525bf6185d29ecb", "2a32b76ac19c1942bf5942dbbd2a1566e5f1ae9833e421ebcf36d3522715e153") },
  { family: "Spectral", category: "serif", roles: ["body", "title"], character: "Elegant, light editorial serif. Magazines, cultural programs, refined reports.",
    source: `${GOOGLE}/spectral`, license: ["OFL.txt", "501d6ceca8e552630fe3aa9442b9a818565680a1a2f79f3fb8c13d6f309a9e98"],
    faces: ribbi("Spectral", "", "c89021dc20720c8d0dcf40b0b2f6e00c13665fa8041717f581396f51b8c78f5d", "70ddb1ec6ae3b0b8d0c79231f670de786978f19baeba2130757526e407aebf9b", "7ec97244259db4008c4b1224c7914e5371c797c0044af9d85c2d761ba0e5f787", "709fa4f2da9be216fd52125db2d6caa4f90150f48de1a453c9ecf91117ab49b6") },
  { family: "Zilla Slab", category: "slab", roles: ["headings", "body"], character: "Friendly, journalistic slab serif. Headlines, newsletters, posters.",
    source: `${GOOGLE}/zillaslab`, license: ["OFL.txt", "240b385d3ec8c8d5c1d4af2bbba6ac72bac0309a80c1a8ff112c168643cc6811"],
    faces: ribbi("ZillaSlab", "", "41a4626844da9216b031308d4423045c765fe4231d99862d85d7d74509d37703", "4ec3a04a4eef37074b42ef542e4d874e13646668cfe65256e0bf100441cf8719", "ff0cd7a2f0db59d017d51b4ed9003f58bf21ae218ab2a965aa3bc1dd894c152b", "5891a78d63aab318fac4a89d40d4d663d18f6b55b4b0644caf463df6190113f1") },
  { family: "Arvo", category: "slab", roles: ["headings", "title"], character: "Geometric slab with strong, even strokes. Bold headings, posters, menus.",
    source: `${GOOGLE}/arvo`, license: ["OFL.txt", "359671bf16c00cae69cb66d041296b2adc7a4becd73a463cb8c5e101d97c7986"],
    faces: ribbi("Arvo", "", "f41bd41471ec2db7140351bdde614da5341524503598ff7fe79f3c89c13b605e", "6239b2edee762db0ab99343137c9ba15ae81fc843da2e76a0a395781748cc21f", "a2eb63a0771b8d13d8e54bf650a02aef813eeaa2e10f6298358e6b15d26c6686", "fc29e57f5558873e41ca9ff9a9c77521565f12c6972756d0fbcc592e1f0f4edb") },
  { family: "DM Serif Display", category: "display", roles: ["title", "headings"], character: "High-contrast, elegant display serif. Titles and large headings only; no bold face.",
    source: `${GOOGLE}/dmserifdisplay`, license: ["OFL.txt", "a3e5cdd67d4571dd0a24fcc968de0efde7ae97ef752daf0906e4767619dd7231"],
    faces: ribbi("DMSerifDisplay", "", "8cc3643535edf039aa5d95440a8542735e9197e4f4b8d9303e980fefbf5ab616", undefined, "df74c0ac387baeaeb0fe4f2324e1668e6a3ed8c09cd9796fe162c71753e19e45") },
  { family: "Abril Fatface", category: "display", roles: ["title"], character: "Heavy, high-contrast poster face. Titles and a large first-level heading only; one weight.",
    source: `${GOOGLE}/abrilfatface`, license: ["OFL.txt", "aba8997e16b1e3888c6e855ba883c70d96bd4375bff8cb9c7ce0f097200f74b8"],
    faces: ribbi("AbrilFatface", "", "5971d4a3758a922a9fedc7f6fb825a96341a2e718c45a4b2c9a6b417c8c4dbe9") },
  { family: "Bebas Neue", category: "display", roles: ["title", "headings"], character: "Tall, condensed capitals (lowercase prints as capitals). Titles, first-level headings, posters, labels; one weight.",
    source: `${GOOGLE}/bebasneue`, license: ["OFL.txt", "72082f6cb4d04be2ecf7cc7d9e1e7d73787f0af8a5a278a47cade70c16b78341"],
    faces: ribbi("BebasNeue", "", "08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73") },
  { family: "Oswald", category: "display", roles: ["headings", "title"], character: "Condensed gothic sans. Compact, punchy headings, posters, data labels; no italic.",
    source: `${GITHUB}/googlefonts/OswaldFont/89795261ac9eeb9aa8cd99f43982c4e4b0e53261`, license: ["OFL.txt", "0fd731a904b729a4e02eaf5e8ebd06783edd9abe400e8882760160230675b652"],
    faces: ribbi("Oswald", "fonts/ttf/", "0d9980da817ee71ad9c34bb46950fcf15dd53e928031f39d2e11ae19178ab826", "eb7d46f856dd57f18a8c03d033c57802692bf127f01dbd95ba8984338e6b5135") },
  { family: "IBM Plex Mono", category: "mono", roles: ["headings", "body"], character: "Monospaced, engineered. A technical or typewriter look for headings or short memos; pairs with IBM Plex Serif.",
    source: `${GOOGLE}/ibmplexmono`, license: ["OFL.txt", "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da"],
    faces: ribbi("IBMPlexMono", "", "6a3412f058c7d8dfd9170c41e85ade48e5156ecb89356110ca57a0a27734af46", "ac27abd6450a64dd94467580a02fe6235156d5b92f2926ebbc8e7489df64e0be", "3362fc791b0652193328b862c1c5f23a789bc7288b1617fa63302f88689a2a34", "af4e05a761e98c1adf064c48a6352c9bec1a6ad70982cd2a544149323391f98e") },
  { family: "Caveat", category: "handwriting", roles: ["title"], character: "Casual handwriting. The title of an informal card, note or invitation only; never body text. No italic.",
    source: `${GITHUB}/googlefonts/caveat/fc2a58c4d2ec864d8a2ab7e434f427b01dbe89e5`, license: ["OFL.txt", "1f9d81d094273d82f3898a1ee8b598a717d050ecbf5ff7bede105b704880157b"],
    faces: ribbi("Caveat", "fonts/ttf/", "7af58d70e539c9195cc328617a68c9961ed804a4404b0b818989ba7c013e8776", "29e5cf4177d79af56c256c24f687fd6a74c3d04c3c4660ccca87b0a6d1fa3452") },
];
const byFamily = new Map(BUNDLED_FONTS.map((f) => [f.family, f]));
export const bundledFont = (family: string): BundledFont | undefined => byFamily.get(family);
// The file name each face has in fonts/.
export const fontFile = (path: string) => path.slice(path.lastIndexOf("/") + 1);
// Whether a family has a bold face; installed families are assumed to. Headings
// in a family without one stay at its regular weight rather than Word's synthetic bold.
export function hasBold(family: string): boolean {
  const font = bundledFont(family);
  return !font || !!font.faces.bold;
}
