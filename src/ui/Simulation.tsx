/**
 * 模擬表示。館内座標での遊泳・部屋間移動を机上で確認する開発補助。
 * カメラ映像もSLAMも使わない。物理空間固定ARの合格根拠にしない（docs/02 §10）。
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Aquarium, type AquariumStats } from '../aquarium/aquarium';
import { resolveFacility } from '../app/facility';
import type { AppCtx } from './App';

export function Simulation({ ctx }: { ctx: AppCtx }) {
  const mount = useRef<HTMLDivElement>(null);
  const [stats, setStats] = useState<AquariumStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');

  useEffect(() => {
    let disposed = false;
    let raf = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let aq: Aquarium | null = null;
    (async () => {
      const fac = await resolveFacility(ctx.svc.repo, ctx.session.demoFacility);
      if (!fac.placeable || !fac.config || fac.config.status === 'unconfigured') {
        setError('施設設定（実測または明示デモ）がないため模擬表示できません');
        return;
      }
      const f = fac.config;
      setLabel(fac.source === 'explicit-demo' ? '架空デモ施設' : `実測設定 ${f.facilityId} rev${f.revision}`);
      const el = mount.current!;
      renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.setSize(el.clientWidth, el.clientHeight);
      el.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0b2633);
      const xs = f.zones.flatMap((z) => z.polygonXZ.map((p) => p.x));
      const zs = f.zones.flatMap((z) => z.polygonXZ.map((p) => p.z));
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
      const camera = new THREE.PerspectiveCamera(50, el.clientWidth / el.clientHeight, 0.1, 200);
      camera.position.set(cx, span * 1.1, cz + span * 0.9);
      camera.lookAt(cx, 0.8, cz);
      const root = new THREE.Group();
      scene.add(root);
      for (const z of f.zones) {
        const pts = [...z.polygonXZ, z.polygonXZ[0]!].map((p) => new THREE.Vector3(p.x, z.floorY, p.z));
        root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x9ad1e6 })));
      }
      for (const p of f.portals) {
        const pts = [new THREE.Vector3(p.startXZ.x, 0.02, p.startXZ.z), new THREE.Vector3(p.endXZ.x, 0.02, p.endXZ.z)];
        root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffd54f })));
      }
      root.add(new THREE.GridHelper(Math.ceil(span) + 2, Math.ceil(span) + 2, 0x335566, 0x223344).translateX(cx).translateZ(cz));
      try {
        aq = await Aquarium.create({ repo: ctx.svc.repo, area: f, selected: ctx.session.selected, root });
      } catch (e) {
        setError((e as Error).message);
      }
      if (disposed) return;
      let last = performance.now();
      const t0 = last;
      let n = 0;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        aq?.step((now - last) / 1000);
        last = now;
        aq?.render((now - t0) / 1000, true);
        renderer!.render(scene, camera);
        if (++n % 30 === 0 && aq) setStats(aq.stats());
      };
      raf = requestAnimationFrame(loop);
    })();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      aq?.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, [ctx.svc.repo, ctx.session.demoFacility, ctx.session.selected]);

  return (
    <div className="sim-screen">
      <div className="sim-banner">模擬表示（実機ARではありません）・{label}</div>
      <div ref={mount} className="sim-mount" />
      <div className="sim-foot">
        {error && <span className="error">{error}</span>}
        {stats && (
          <span>
            保存 {stats.storedArtworks}・泳いでいる {stats.logicalFish}・描画 {stats.meshes}・テクスチャ {stats.textures}
            {stats.missingTemplate ? `・台紙不足 ${stats.missingTemplate}` : ''}
          </span>
        )}
        <button onClick={() => ctx.go({ name: 'explore-prep' })}>もどる</button>
      </div>
    </div>
  );
}
