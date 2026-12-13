const libs = [
    'ai', 'sticker', 'imageEnhance', 'videoSearch', 'spotify',
    'economy', 'minigame', 'stats', 'groupRoles'
];

let failed = [];
for (const lib of libs) {
    try {
        require(`./lib/${lib}`);
        console.log(`✅ lib/${lib}.js  -> OK`);
    } catch (e) {
        console.log(`❌ lib/${lib}.js  -> ERROR: ${e.message}`);
        failed.push(lib);
    }
}

console.log('\n===================================');
if (failed.length === 0) {
    console.log('🎉 SEMUA FILE BAGIAN 3 BERHASIL DI-LOAD!');
} else {
    console.log(`⚠️ ADA ${failed.length} FILE YANG GAGAL.`);
}