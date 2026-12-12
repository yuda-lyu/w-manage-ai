import rollupFiles from 'w-package-tools/src/rollupFiles.mjs'


let fdSrc = './src'
let fdTar = './dist'


rollupFiles({
    fns: 'WManageAi.mjs',
    fdSrc,
    fdTar,
    nameDistType: 'kebabCase',
    globals: {
        'path': 'path',
        'fs': 'fs',
        'os': 'os',
        'util': 'util',
        'child_process': 'child_process',
    },
    external: [
        'path',
        'fs',
        'os',
        'util',
        'child_process',
    ],
})
