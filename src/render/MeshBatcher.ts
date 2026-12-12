import {
  Color3, Color4, Matrix, Mesh, Quaternion, Scene, StandardMaterial, Vector3, VertexData,
} from './babylon';

const tmpV = new Vector3();
const tmpN = new Vector3();

/**
 * 把大量靜態方塊、圓柱、球合併成「一個」網格（一次繪製），地圖上千棟建築也跑得動。
 * 每個形狀用頂點顏色上色，所以只需要一種材質。
 */
export class MeshBatcher {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];

  private static boxTemplate = VertexData.CreateBox({ size: 1 });
  private static cylTemplates = new Map<number, VertexData>();
  private static sphereTemplate = VertexData.CreateIcoSphere({ radius: 0.5, subdivisions: 1, flat: true });

  get vertexCount() {
    return this.positions.length / 3;
  }

  addVertexData(vd: VertexData, m: Matrix, color: Color3 | Color4) {
    const pos = vd.positions!;
    const nor = vd.normals!;
    const idx = vd.indices!;
    const base = this.positions.length / 3;
    const a = color instanceof Color4 ? color.a : 1;
    for (let i = 0; i < pos.length; i += 3) {
      Vector3.TransformCoordinatesFromFloatsToRef(pos[i], pos[i + 1], pos[i + 2], m, tmpV);
      Vector3.TransformNormalFromFloatsToRef(nor[i], nor[i + 1], nor[i + 2], m, tmpN);
      tmpN.normalize();
      this.positions.push(tmpV.x, tmpV.y, tmpV.z);
      this.normals.push(tmpN.x, tmpN.y, tmpN.z);
      this.colors.push(color.r, color.g, color.b, a);
    }
    for (let i = 0; i < idx.length; i++) this.indices.push(base + idx[i]);
  }

  /** 方塊：中心 (x,y,z)、尺寸 (sx,sy,sz)，可繞 y 軸旋轉。 */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color3 | Color4, rotY = 0) {
    const m = Matrix.Compose(new Vector3(sx, sy, sz), Quaternion.RotationYawPitchRoll(rotY, 0, 0), new Vector3(x, y, z));
    this.addVertexData(MeshBatcher.boxTemplate, m, color);
  }

  /** 以底面角落座標定義的方塊（俯視矩形 + 底部高度 + 高度）。 */
  boxRect(x0: number, z0: number, x1: number, z1: number, y0: number, h: number, color: Color3 | Color4) {
    this.box((x0 + x1) / 2, y0 + h / 2, (z0 + z1) / 2, x1 - x0, h, z1 - z0, color);
  }

  cylinder(x: number, y: number, z: number, diameter: number, height: number, color: Color3, tessellation = 6) {
    let t = MeshBatcher.cylTemplates.get(tessellation);
    if (!t) {
      t = VertexData.CreateCylinder({ diameter: 1, height: 1, tessellation });
      MeshBatcher.cylTemplates.set(tessellation, t);
    }
    const m = Matrix.Compose(new Vector3(diameter, height, diameter), Quaternion.Identity(), new Vector3(x, y, z));
    this.addVertexData(t, m, color);
  }

  /** 圓錐（斗笠、遮陽傘）：底面直徑 diameter，尖端朝上 */
  cone(x: number, y: number, z: number, diameter: number, height: number, color: Color3, tessellation = 10) {
    const key = -tessellation;
    let t = MeshBatcher.cylTemplates.get(key);
    if (!t) {
      t = VertexData.CreateCylinder({ diameterTop: 0, diameterBottom: 1, height: 1, tessellation });
      MeshBatcher.cylTemplates.set(key, t);
    }
    const m = Matrix.Compose(new Vector3(diameter, height, diameter), Quaternion.Identity(), new Vector3(x, y, z));
    this.addVertexData(t, m, color);
  }

  sphere(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color3) {
    const m = Matrix.Compose(new Vector3(sx, sy, sz), Quaternion.Identity(), new Vector3(x, y, z));
    this.addVertexData(MeshBatcher.sphereTemplate, m, color);
  }

  build(name: string, scene: Scene, material?: StandardMaterial): Mesh {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = this.positions;
    vd.normals = this.normals;
    vd.colors = this.colors;
    vd.indices = this.indices;
    vd.applyToMesh(mesh, false);
    mesh.material = material ?? MeshBatcher.defaultMaterial(scene);
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    mesh.doNotSyncBoundingInfo = true;
    return mesh;
  }

  private static mat: StandardMaterial | null = null;
  static defaultMaterial(scene: Scene): StandardMaterial {
    if (!this.mat || this.mat.getScene() !== scene) {
      const m = new StandardMaterial('vertexColorMat', scene);
      m.specularColor = new Color3(0.05, 0.05, 0.05);
      m.diffuseColor = Color3.White();
      this.mat = m;
    }
    return this.mat;
  }
}

export function hex(h: string): Color3 {
  return Color3.FromHexString(h);
}
