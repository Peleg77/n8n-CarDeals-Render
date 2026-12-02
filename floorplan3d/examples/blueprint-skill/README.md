# Output of the Nyxera0x/blueprint skill on the sample plan

Made with the [Nyxera0x/blueprint](https://github.com/Nyxera0x/blueprint) Claude Code skill (MIT), run on
`../sample-plan.jpg` for comparison with this site's own viewer. Blender 5.2.5 (bpy module), Cycles on CPU.
Materials and models: Poly Haven, CC0.

| File | What |
|---|---|
| `blueprint_film.mp4` | The build-itself film with the skill's generated sound. Preview quality: 640x360, 15 fps, 24.6 s |
| `render_dollhouse.png` | Dollhouse still, 1920x1080, 128 samples |
| `render_living.png` | Reception room, 1280x720, 40 samples |
| `render_bedroom.png` | Bedroom 3, 1280x720, 40 samples |
| `walls_dbg.png` | The skill's wall-tracing check: walls red, floor green, windows blue, doors orange |

The skill's apartment example was adapted to this plan: solid black walls, scale from the printed room sizes
(58 px/m at 2x), no balcony, angled bay windows, CPU rendering. Openings and furniture were read off the plan by hand,
as the skill's method asks.
