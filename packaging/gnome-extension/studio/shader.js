// GNOME 51 moved Shell's offscreen fragment effects into Clutter and changed
// uniform locations to names. Keep the shader source identical on both shells.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Cogl from 'gi://Cogl';
import Shell from 'gi://Shell';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';

export function fragmentEffect(typeName, declarations, fragment) {
    // Simple Manager: its own type names, as Desktop Studio's extension may already have registered these in this session.
    typeName = `SimpleManager${typeName}`;
    if (parseInt(Config.PACKAGE_VERSION, 10) >= 51) {
        return GObject.registerClass({GTypeName: typeName}, class extends Clutter.ShaderEffect {
            vfunc_get_static_snippet() {
                return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, fragment);
            }

            setVector(name, values) {
                this.set_uniform_float(name, values.length, values);
            }
        });
    }
    return GObject.registerClass({GTypeName: typeName}, class extends Shell.GLSLEffect {
        vfunc_build_pipeline() {
            this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, declarations, fragment, false);
        }

        setVector(name, values) {
            this.set_uniform_float(this.get_uniform_location(name), values.length, values);
        }
    });
}
