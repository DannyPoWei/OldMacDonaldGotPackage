/**
 * Babylon.js 的集中匯入點。只匯入實際用到的模組，讓下載檔案小很多
 * （直接 import '@babylonjs/core' 會把整個引擎都打包進來）。
 */
export { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
export { Vector3, Matrix, Quaternion } from '@babylonjs/core/Maths/math.vector';
export { Engine } from '@babylonjs/core/Engines/engine';
export { Scene } from '@babylonjs/core/scene';
export { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
export { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
export { Mesh } from '@babylonjs/core/Meshes/mesh';
export { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
export { TransformNode } from '@babylonjs/core/Meshes/transformNode';
export { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
export { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
export { TargetCamera } from '@babylonjs/core/Cameras/targetCamera';

import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateDisc } from '@babylonjs/core/Meshes/Builders/discBuilder';
import '@babylonjs/core/Meshes/Builders/icoSphereBuilder';
import '@babylonjs/core/Meshes/instancedMesh';
export { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh';

export const MeshBuilder = { CreateBox, CreateSphere, CreateCylinder, CreatePlane, CreateDisc };
