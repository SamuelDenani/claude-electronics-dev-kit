import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LIGHT, holoFill, holoLine, holoPlane, solidPlane } from './materials.js';

/** Collects the meshes of one part and derives its hologram from them. */
export class PartBuilder {
  readonly group = new THREE.Group();

  add(geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, options: { holo?: boolean; rotate?: [number, number, number] } = {}): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    if (options.rotate) mesh.rotation.set(...options.rotate);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.holo = options.holo ?? true;
    this.group.add(mesh);
    return mesh;
  }

  /** Box placed by its bottom face. */
  box(w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0, radius = 0, holo = true): THREE.Mesh {
    const geometry = radius ? new RoundedBoxGeometry(w, h, d, 3, radius) : new THREE.BoxGeometry(w, h, d);
    const mesh = this.add(geometry, material, x, y + h / 2, z, { holo });
    // Rounded corners have no sharp edges to trace, so the hologram outlines the plain box.
    if (radius) mesh.userData.outline = new THREE.BoxGeometry(w, h, d);
    return mesh;
  }

  cylinder(r: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, axis: 'x' | 'y' | 'z' = 'y', segments = 40, top = r): THREE.Mesh {
    const rotate: [number, number, number] = axis === 'y' ? [0, 0, 0] : axis === 'x' ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0];
    return this.add(new THREE.CylinderGeometry(top, r, h, segments), material, x, axis === 'y' ? y + h / 2 : y, z, { rotate });
  }

  /** Flat decal facing up, or down when flipped. */
  decal(w: number, d: number, texture: THREE.Texture, x: number, y: number, z: number, options: { down?: boolean; roughness?: number; ghost?: boolean } = {}): THREE.Mesh {
    const material = new THREE.MeshStandardMaterial({ map: texture, transparent: true, roughness: options.roughness ?? 0.55, clippingPlanes: [solidPlane], polygonOffset: true, polygonOffsetFactor: -2 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
    mesh.rotation.x = options.down ? Math.PI / 2 : -Math.PI / 2;
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    mesh.userData.holo = false;
    this.group.add(mesh);
    if (options.ghost) {
      const light = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({
        map: texture, color: LIGHT.holo, transparent: true, depthWrite: false, clippingPlanes: [holoPlane],
      }));
      light.position.copy(mesh.position);
      light.rotation.copy(mesh.rotation);
      light.userData.ghost = true;
      light.renderOrder = 1; // over the dark hologram body, so pin labels stay readable
      this.group.add(light);
    }
    return mesh;
  }

  /** Same small solid repeated many times. */
  repeat(geometry: THREE.BufferGeometry, material: THREE.Material, spots: [number, number, number][], holo = false): void {
    const mesh = new THREE.InstancedMesh(geometry, material, spots.length);
    const m = new THREE.Matrix4();
    spots.forEach(([x, y, z], i) => mesh.setMatrixAt(i, m.makeTranslation(x, y, z)));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.holo = holo;
    this.group.add(mesh);
  }

  finish(): THREE.Group {
    this.group.updateMatrixWorld(true);
    const edges: number[] = [];
    const fills: THREE.BufferGeometry[] = [];
    const v = new THREE.Vector3();
    const addEdges = (geometry: THREE.BufferGeometry, matrix: THREE.Matrix4) => {
      const position = new THREE.EdgesGeometry(geometry, 28).getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(matrix);
        edges.push(v.x, v.y, v.z);
      }
    };
    for (const child of this.group.children) {
      if (!(child instanceof THREE.Mesh) || !child.userData.holo) continue;
      if (child instanceof THREE.InstancedMesh) {
        const m = new THREE.Matrix4();
        for (let i = 0; i < child.count; i++) {
          child.getMatrixAt(i, m);
          addEdges(child.geometry, m);
        }
        continue;
      }
      addEdges((child.userData.outline as THREE.BufferGeometry | undefined) ?? child.geometry, child.matrix);
      const flat = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
      for (const name of Object.keys(flat.attributes)) if (name !== 'position') flat.deleteAttribute(name);
      fills.push(flat.applyMatrix4(child.matrix));
    }
    if (edges.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
      const lines = new THREE.LineSegments(geometry, holoLine);
      lines.userData.ghost = true;
      lines.renderOrder = 1;
      this.group.add(lines);
    }
    const merged = fills.length ? mergeGeometries(fills) : null;
    if (merged) {
      const ghost = new THREE.Mesh(merged, holoFill);
      ghost.userData.ghost = true;
      this.group.add(ghost);
    }
    return this.group;
  }
}
