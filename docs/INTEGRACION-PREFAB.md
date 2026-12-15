# Integración MICAA → página de casas prefabricadas (BuildYourCube5)

Endpoint **solo lectura** que entrega el precio y las características de cada nivel (Básico / Confort / Premium)
de la casa-módulo de 9 m², calculados **en vivo** con el APU de MICAA.

```
GET /api/integrations/prefab-models[?budgetIds=80,81]
Authorization: Bearer <PREFAB_INTEGRATION_TOKEN>      (alternativa: cabecera X-Integration-Token)
```

## Variables de entorno (MICAA)

| Variable | Obligatoria | Por defecto | Descripción |
|---|---|---|---|
| `PREFAB_INTEGRATION_TOKEN` | sí | — | Token compartido con BuildYourCube5 (≥ 24 caracteres, aleatorio). Sin ella el endpoint responde 503. **No se guarda en el código.** |
| `PREFAB_LEVEL_BUDGETS` | no | `basico:72,confort:73,premium:74` | Presupuesto de MICAA de cada nivel. |
| `PREFAB_OWNER_USERNAME` | no | `casasprefabricadas` | Solo se pueden leer presupuestos de proyectos de este usuario (el token no da acceso a otras cuentas). |
| `PREFAB_MODULE_AREA_M2` | no | `9` | Área del módulo para Bs/m². |

Generar un token: `openssl rand -hex 32`.

## Qué calcula

Por cada presupuesto: recalcula cada ítem con `computeActivityApu` (insumos actuales + overrides del proyecto/ítem) y suma.
`total` = Σ ítems (ya incluye el recargo del APU: gastos generales 8 %, utilidad 15 %, IT 3,09 % → ×1,2804). **No se suma nada más.**
Se excluye la línea de transporte del presupuesto (la página calcula su propio transporte). `pricePerM2 = total / 9`.
Si el APU en vivo de un ítem falla se usa el precio guardado y se avisa en `warnings`. No escribe nada en la base de datos.

Respuesta (resumida):

```json
{ "generatedAt": "...", "currency": "BOB", "models": [
  { "level": "basico", "budgetId": 72, "projectId": 89, "total": 53453.82, "moduleAreaM2": 9, "pricePerM2": 5939.31,
    "includesMarkup": true, "transportExcluded": true, "computedAt": "...", "itemCount": 29,
    "partidas": [{ "phase": "...", "items": 5, "subtotal": 1234.5 }],
    "specifications": { "walls": "...", "roof": "...", "floor": "...", "door": "...", "window": "..." },
    "lines": [{ "itemId": 1, "activityId": 673, "name": "...", "unit": "m2", "quantity": 25.91, "unitPrice": 317.8, "subtotal": 8234.0, "phase": "..." }],
    "warnings": [] } ] }
```

## Características (paredes, techo, piso, puerta, ventana)

Se derivan de las partidas del presupuesto con el mapa **actividad → característica** de `server/prefab-integration-core.ts`
(`DEFAULT_SPEC_MAP`; el orden del arreglo es el orden del texto). Una actividad puede aportar a varios campos
(p. ej. la membrana térmica va en muros y techo). Las actividades que no estén en el mapa no aparecen en la ficha (sí en `lines`).

Para cambiar textos o añadir actividades **sin desplegar**, crear la fila `system_settings.prefab_spec_map` con un JSON:

```json
[{ "activityId": 673, "slots": ["walls"], "label": "estructura steel frame …" },
 { "activityId": 690, "slots": ["window"], "label": "ventana de aluminio con vidrio templado", "withQty": true }]
```

(`slots`: walls | roof | floor | door | window; `withQty` añade la cantidad solo si la unidad es m².)

## Seguridad

Solo GET, token en tiempo constante, límite de 30 solicitudes/min por IP, `Cache-Control: no-store`,
solo presupuestos del usuario `PREFAB_OWNER_USERNAME`. Para rotar el token: cambiar la variable en MICAA y en BuildYourCube5.

## Pruebas

`npm run test:prefab` (núcleo puro: token, mapa de características, resumen por partida, Bs/m²).
