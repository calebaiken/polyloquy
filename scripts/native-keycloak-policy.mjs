// Declared before provider startup. Floors are available capacity, not total RAM.
export const nativeKeycloakPolicy = Object.freeze({
    version: 3,
    compile: { heapMiB: 768, physicalMiB: 1024, commitMiB: 2048, diskGiB: 4, seconds: 120 },
    provider: { physicalMiB: 768, commitMiB: 1536, diskGiB: 8, seconds: 240 },
    startup: Object.freeze({prepareSeconds:300,postgresSeconds:120,identitySeconds:240,totalSeconds:660}),
    probe: { physicalMiB: 384, commitMiB: 768, diskGiB: 4, seconds: 210 },
    cleanupSeconds: 35,
    engineHeap: '128MiB target only; flutter_tester rejects custom VM heap flags. No hard heap cap claimed.',
    reason: 'Compiler OOM retained. Prospective separate prepare300/PG120/IdP240 total660 startup phases replace the old combined240 readiness window; no old run extended. Provider floors and HTTP15s/introspection3s/browser180s/storage2560 unchanged.',
});
